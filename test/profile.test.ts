import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeCacheRoot, claudeEngine, claudeLogFolder, claudeWritable } from "../src/engines/claude.ts";
import { copilotEngine, copilotHome, copilotStage } from "../src/engines/copilot.ts";
import { realpathLoose } from "../src/lib/paths.ts";
import { sandboxProfile, sbplString } from "../src/run/profile.ts";
import { runMarker, workerEnv, WORKER_IDENTITY } from "../src/run/profile.ts";
import type { ProfileRules, SandboxPaths } from "../src/run/profile.ts";
import type { EngineSandbox } from "../src/engines/engine.ts";
import { ENGINES } from "../src/engines/index.ts";
import { claudeRules, copilotRules, layoutOf, runOf, workerClaudeDir } from "./helpers/rules.ts";
import { tempDir } from "./helpers/tmp.ts";

/** The paths of run r0001 of project demo, all under `home`. */
function paths(home: string): SandboxPaths {
  return {
    home,
    clone: join(home, ".factory-worktrees/demo/r0001"),
    runTmp: join(home, ".factory-worktrees/demo/r0001.tmp"),
    repo: join(home, "repos/demo"),
    codeRoot: join(home, "repos"),
    workspace: join(home, "factories/demo"),
    factoriesRoot: join(home, "factories"),
    worktreesRoot: join(home, ".factory-worktrees"),
    pluginRoot: join(home, "plugin"),
    extraWritable: [],
    extraDenyRead: [],
  };
}

test("escapes quotes and backslashes in paths", (t) => {
  assert.equal(sbplString(`/a "b" c\\d`), `"/a \\"b\\" c\\\\d"`);
  const home = tempDir(t);
  const workspace = join(home, `my "odd" sp\\ace`);
  const profile = sandboxProfile({ ...paths(home), workspace }, claudeRules(paths(home)));
  assert.ok(profile.includes(`(subpath "${home}/my \\"odd\\" sp\\\\ace")`), profile);
});

test("realpaths a symlinked path", (t) => {
  const home = tempDir(t);
  const target = tempDir(t);
  const link = join(home, "linked-repo");
  symlinkSync(target, link);
  const profile = sandboxProfile({ ...paths(home), repo: link, extraDenyRead: [join(link, "not-yet/there")] }, claudeRules(paths(home)));
  assert.ok(profile.includes(`(deny file-write* (subpath ${sbplString(target)}))`), profile);
  assert.ok(profile.includes(`(subpath ${sbplString(join(target, "not-yet/there"))})`), profile);
  assert.ok(!profile.includes(link), "the symlink's own path stays out of the profile");
});

test("realpaths /var to /private/var", (t) => {
  const home = tempDir(t);
  if (!home.startsWith("/private/var/")) {
    t.skip(`temp folders aren't under /private/var here: ${home}`);
    return;
  }
  const sp = paths(home.replace(/^\/private\/var\//, "/var/"));
  const profile = sandboxProfile(sp, claudeRules(sp));
  assert.ok(profile.includes(`(subpath ${sbplString(join(home, "factories/demo"))})`), profile);
  assert.ok(!/"\/var\//.test(profile), profile);
});

test("rule order", (t) => {
  const home = tempDir(t);
  mkdirSync(join(home, "repos/demo"), { recursive: true });
  const sp = paths(home);
  const profile = sandboxProfile(sp, claudeRules(sp));
  const blocks = [
    /^\(version 1\)$/m,
    /^\(allow default\)$/m,
    /^\(deny file-write\*\)$/m,
    /^\(allow file-write\*$/m,
    /^\(deny file-read\*$/m,
    /^\(allow file-read\* \(subpath "[^"]*\/repos\/demo"\)\)$/m,
    /^\(deny file-read\* file-write\*$/m,
    /^\(allow file-read\* file-write\*$/m,
    /^\(deny file-write\*$/m,
    /^\(allow file-write\* \(subpath "[^"]*\/plugins\/store"\)\)$/m,
    /^\(allow file-read-metadata$/m,
    /^\(deny file-write\* \(subpath /m,
    /^\(deny process-exec$/m,
    /^\(deny signal\)$/m,
    /^\(allow signal \(target same-sandbox\)\)$/m,
    /^\(deny job-creation\)$/m,
    /^\(deny lsopen\)$/m,
    /^\(deny appleevent-send\)$/m,
  ];
  const indices = blocks.map((re) => {
    const m = re.exec(profile);
    assert.ok(m, `missing ${re}:\n${profile}`);
    return m.index;
  });
  for (let i = 1; i < indices.length; i++) {
    assert.ok(indices[i - 1]! < indices[i]!, `${blocks[i - 1]} comes before ${blocks[i]}:\n${profile}`);
  }
  assert.equal(profile.match(/^\(/gm)?.length, blocks.length, `exactly these blocks:\n${profile}`);
});

/** The text of the block that starts with `head` (a whole line). */
function block(profile: string, head: string): string {
  const start = profile.indexOf(`\n${head}\n`);
  assert.ok(start >= 0, `no block ${head}:\n${profile}`);
  const end = profile.indexOf("\n(", start + 1);
  return profile.slice(start, end < 0 ? undefined : end);
}

test("the workers' config folder is allowed after the deny", (t) => {
  const home = tempDir(t);
  const p = paths(home);
  const profile = sandboxProfile(p, claudeRules(p));
  const deny = block(profile, "(deny file-read* file-write*");
  const allow = block(profile, "(allow file-read* file-write*");
  assert.ok(deny.includes(`(subpath ${sbplString(join(home, ".config/software-factory"))})`), deny);
  assert.ok(profile.indexOf(deny) < profile.indexOf(allow));
  for (const dir of [p.clone, p.runTmp, workerClaudeDir(p.home)]) {
    assert.ok(allow.includes(`(subpath ${sbplString(dir)})`), allow);
  }
});

test("the workers' folder: the folder and its instruction files write-denied after it is allowed, its plugin state allowed back", (t) => {
  const home = tempDir(t);
  const p = paths(home);
  const profile = sandboxProfile(p, claudeRules(p));
  const allow = block(profile, "(allow file-read* file-write*");
  const deny = block(profile, "(deny file-write*");
  assert.ok(profile.indexOf(allow) < profile.indexOf(deny));
  const at = (rel: string): string => sbplString(join(workerClaudeDir(p.home), rel));
  assert.ok(deny.includes(`(literal ${sbplString(workerClaudeDir(p.home))})`), deny);
  for (const file of ["CLAUDE.md", "CLAUDE.local.md", "settings.json", "settings.local.json"]) {
    assert.ok(deny.includes(`(literal ${at(file)})`), `${file} in:\n${deny}`);
  }
  for (const dir of ["skills", "agents", "commands", "rules", "hooks", "output-styles", "plugins"]) {
    assert.ok(deny.includes(`(subpath ${at(dir)})`), `${dir} in:\n${deny}`);
  }
  // Never what Claude Code writes there (verified Q8).
  for (const kept of [".claude.json", "sessions", "session-env", "cache", "projects"]) {
    assert.ok(!deny.includes(at(kept)), `${kept} in:\n${deny}`);
  }
  const back = `(allow file-write* (subpath ${at("plugins/store")}))`;
  assert.ok(profile.indexOf(deny) < profile.indexOf(back), profile);
});

test("signals: denied, then allowed within the worker's own sandbox", (t) => {
  const sp = paths(tempDir(t));
  const profile = sandboxProfile(sp, claudeRules(sp));
  const deny = profile.indexOf("\n(deny signal)\n");
  assert.ok(deny > 0, profile);
  assert.ok(profile.indexOf("\n(allow signal (target same-sandbox))\n") > deny, profile);
});

test("the folders above the worker's own may be stat'd, not read", (t) => {
  const home = tempDir(t);
  const p = paths(home);
  const profile = sandboxProfile(p, claudeRules(p));
  const stat = block(profile, "(allow file-read-metadata");
  const dirs = [p.worktreesRoot, join(p.worktreesRoot, "demo"), join(home, ".config/software-factory")];
  dirs.push(home, p.codeRoot);
  for (const dir of dirs) {
    assert.ok(stat.includes(`(literal ${sbplString(dir)})`), `${dir} in:\n${stat}`);
  }
  assert.ok(!stat.includes("(subpath"), stat);
  assert.ok(!stat.includes(`(literal ${sbplString(p.clone)})`), stat);
  assert.ok(!stat.includes(`(literal "/")`), stat);
  assert.equal(stat.split(`(literal ${sbplString(p.worktreesRoot)})`).length, 2, "each folder once");
});

test("each block holds its paths", (t) => {
  const home = tempDir(t);
  const p = {
    ...paths(home),
    extraWritable: [join(home, "scratch")],
    extraDenyRead: [join(home, "secret-notes"), "/opt/other"],
  };
  const profile = sandboxProfile(p, claudeRules(p));
  const writable = block(profile, "(allow file-write*");
  for (const dir of [p.clone, p.runTmp, workerClaudeDir(p.home), join(home, "scratch"), ...claudeWritable(home)]) {
    assert.ok(writable.includes(`(subpath ${sbplString(dir)})`), `${dir} in:\n${writable}`);
  }
  for (const dev of ["/dev/null", "/dev/zero", "/dev/dtracehelper", "/dev/tty", "/dev/ptmx"]) {
    assert.ok(writable.includes(`(literal "${dev}")`), writable);
  }
  assert.ok(writable.includes(`(regex #"^/dev/fd/")`), writable);
  assert.equal(writable.match(/\(regex /g)?.length, 1, `/dev/fd/ is the only regex:\n${writable}`);

  const deny = block(profile, "(deny file-read* file-write*");
  for (const dir of [p.workspace, p.factoriesRoot, p.worktreesRoot, p.pluginRoot, ...p.extraDenyRead]) {
    assert.ok(deny.includes(`(subpath ${sbplString(dir)})`), `${dir} in:\n${deny}`);
  }
  const dirs = [".claude", ".config/software-factory", ".ssh", ".config/git/credentials", ".config/gh", ".aws"];
  dirs.push(".config/gcloud", ".azure", ".kube", ".config/hub", ".gnupg", ".zsh_sessions");
  dirs.push("Library/Application Support/Code/User/globalStorage", "Library/Application Support/Claude");
  dirs.push("Library/Caches/claude-cli-nodejs");
  for (const dir of dirs) {
    assert.ok(deny.includes(`(subpath ${sbplString(join(home, dir))})`), `${dir} in:\n${deny}`);
  }
  const files = [".git-credentials", ".netrc", ".docker/config.json", ".npmrc", ".pypirc", ".gitconfig"];
  files.push(".config/git/config", ".zsh_history", ".bash_history");
  for (const file of files) {
    assert.ok(deny.includes(`(literal ${sbplString(join(home, file))})`), `${file} in:\n${deny}`);
  }
  assert.ok(deny.includes(`(prefix ${sbplString(join(home, ".claude.json"))})`), deny);
});

test("the code root is read-denied, the repo read back, and then every private place denied", (t) => {
  const home = tempDir(t);
  const p = paths(home);
  const profile = sandboxProfile(p, claudeRules(p));
  const early = block(profile, "(deny file-read*");
  assert.ok(early.includes(`(subpath ${sbplString(p.codeRoot)})`), early);
  const back = `(allow file-read* (subpath ${sbplString(p.repo)}))`;
  const main = block(profile, "(deny file-read* file-write*");
  assert.ok(profile.indexOf(early) < profile.indexOf(back), profile);
  assert.ok(profile.indexOf(back) < profile.indexOf(main), "the private places stay denied even inside the repo");
  assert.equal(profile.split(back).length, 2, "read back once");
});

test("a sandbox.deny-read entry at or above the repo moves before the read-back; one inside the repo stays after", (t) => {
  const home = tempDir(t);
  const p = paths(home);
  const above = [home, join(home, "repos"), p.repo];
  const inside = join(p.repo, "private");
  const elsewhere = join(home, "notes");
  const profile = sandboxProfile({ ...p, extraDenyRead: [...above, inside, elsewhere] }, claudeRules(p));
  const early = block(profile, "(deny file-read*");
  const main = block(profile, "(deny file-read* file-write*");
  for (const dir of above) {
    assert.ok(early.includes(`(subpath ${sbplString(dir)})`), `${dir} in:\n${early}`);
    assert.ok(!main.includes(`(subpath ${sbplString(dir)})`), `${dir} not in:\n${main}`);
  }
  for (const dir of [inside, elsewhere]) {
    assert.ok(main.includes(`(subpath ${sbplString(dir)})`), `${dir} in:\n${main}`);
    assert.ok(!early.includes(`(subpath ${sbplString(dir)})`), `${dir} not in:\n${early}`);
  }
});

test("a repo that is the home or above, or is or holds a workspace, root or the code root: repo-too-wide", (t) => {
  const home = tempDir(t);
  const p = paths(home);
  // Another spelling of the home folder is the home folder on a case-insensitive volume.
  const wide = [home, "/", p.workspace, p.factoriesRoot, p.worktreesRoot, join(home, "factories/..")];
  for (const repo of [...wide, home.toUpperCase(), p.codeRoot]) {
    assert.throws(() => sandboxProfile({ ...p, repo }, claudeRules(p)), { name: "FactoryError", code: "repo-too-wide" }, repo);
  }
  const holder = join(home, "box");
  assert.throws(() => sandboxProfile({ ...p, repo: holder, workspace: join(holder, "ws") }, claudeRules(p)), {
    code: "repo-too-wide",
  });
  assert.throws(() => sandboxProfile({ ...p, codeRoot: join(home, "src/repos"), repo: join(home, "src") }, claudeRules(p)), {
    code: "repo-too-wide",
    message: /code root/,
  });
  assert.doesNotThrow(() => sandboxProfile({ ...p, repo: join(home, "repos/demo") }, claudeRules(p)));
});

test("the worker's own log folder is allowed back by its exact name, a long one included", (t) => {
  const home = tempDir(t);
  const p = paths(home);
  const allow = block(sandboxProfile(p, claudeRules(p)), "(allow file-read* file-write*");
  const name = p.clone.replace(/[^a-zA-Z0-9]/g, "-");
  assert.equal(claudeLogFolder(home, p.clone), join(claudeCacheRoot(home), name));
  assert.ok(allow.includes(`(subpath ${sbplString(join(claudeCacheRoot(home), name))})`), allow);
  // Past 200 characters, Claude Code cuts the name and adds `-<hash>`: the absolute value of
  // Java's String.hashCode of the working folder, in base 36 (from the binary, verified Q14). The
  // value here was worked out with that formula, checked on "hello" (99162322).
  const long = `/nowhere-sf/${"x".repeat(220)}/r0001`;
  const want = join(claudeCacheRoot(home), `${long.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200)}-hypz92`);
  assert.equal(claudeLogFolder(home, long), want);
  const longP = { ...p, clone: long };
  const longAllow = block(sandboxProfile(longP, claudeRules(longP)), "(allow file-read* file-write*");
  assert.ok(longAllow.includes(`(subpath ${sbplString(want)})`), longAllow);
  assert.equal(block(sandboxProfile(longP, claudeRules(longP)), "(allow file-read* file-write*").match(/\(prefix /g), null);
});

test("~/.claude.json's prefix comes from the realpathed home, and a symlinked file's target is denied too", (t) => {
  const home = tempDir(t);
  mkdirSync(join(home, "dotfiles"));
  writeFileSync(join(home, "dotfiles/claude.json"), "{}\n");
  symlinkSync(join(home, "dotfiles/claude.json"), join(home, ".claude.json"));
  const sp = paths(home.replace(/^\/private\/var\//, "/var/"));
  const deny = block(sandboxProfile(sp, claudeRules(sp)), "(deny file-read* file-write*");
  assert.ok(deny.includes(`(prefix ${sbplString(join(home, ".claude.json"))})`), deny);
  assert.ok(deny.includes(`(literal ${sbplString(join(home, "dotfiles/claude.json"))})`), deny);
  assert.ok(!deny.includes(`(prefix ${sbplString(join(home, "dotfiles/claude.json"))})`), deny);
});

test("background jobs, opening apps and Apple events are denied", (t) => {
  const sp = paths(tempDir(t));
  const profile = sandboxProfile(sp, claudeRules(sp));
  for (const rule of ["(deny job-creation)", "(deny lsopen)", "(deny appleevent-send)"]) {
    assert.ok(profile.includes(`\n${rule}\n`), `${rule} in:\n${profile}`);
  }
});

test("no owner-wide temp folder or cache is writable", (t) => {
  const home = tempDir(t);
  const sp = paths(home);
  const profile = sandboxProfile(sp, claudeRules(sp));
  for (const dir of ["/private/tmp", "/private/var/folders", join(home, ".npm"), join(home, ".cache")]) {
    assert.ok(!profile.includes(`(subpath ${sbplString(dir)})`), `${dir} in:\n${profile}`);
  }
  assert.ok(!profile.includes(`(subpath ${sbplString(join(home, "Library/Caches"))})`), profile);
});

test("claudeWritable: the Keychains and the version locks, never the binary's folder", () => {
  const home = "/Users/someone";
  const want = ["/Users/someone/Library/Keychains", "/Users/someone/.local/state/claude/locks"];
  assert.deepEqual(claudeWritable(home), want);
  for (const dir of claudeWritable(home)) {
    assert.ok(!dir.startsWith("/Users/someone/.local/share/claude"), dir);
    assert.ok(!"/Users/someone/.local/share/claude/versions/2.1.330".startsWith(dir), dir);
  }
});

test("runMarker: the run's id qualified by its project, and nothing else", () => {
  assert.equal(runMarker("demo", "r0001"), "demo.r0001");
  assert.equal(runMarker("my-app2", "r12345"), "my-app2.r12345");
  assert.equal(runMarker("demo", "reading-4242"), "demo.reading-4242", "a reading run's, outside the run ids' form");
  for (const [project, id] of [["Demo", "r0001"], ["../x", "r0001"], ["demo", "0001"], ["demo", "r1"], ["", "r0001"], ["demo", "reading-"], ["demo", "reading-x1"]]) {
    assert.throws(() => runMarker(project!, id!), { name: "FactoryError", code: "bad-run-id" }, `${project}.${id}`);
  }
});

test("workerEnv: temp and caches in the run's temp folder, no git credential helper or prompt", (t) => {
  const home = tempDir(t);
  const runTmp = join(home, ".factory-worktrees/demo/r0001.tmp");
  assert.deepEqual(workerEnv({ runTmp: runTmp.replace(/^\/private\/var\//, "/var/") }, "demo.r0001"), {
    FACTORY_RUN: "demo.r0001",
    TMPDIR: runTmp,
    XDG_CACHE_HOME: join(runTmp, "cache"),
    npm_config_cache: join(runTmp, "npm-cache"),
    npm_config_userconfig: join(runTmp, "npmrc"),
    YARN_CACHE_FOLDER: join(runTmp, "yarn-cache"),
    PIP_CACHE_DIR: join(runTmp, "pip-cache"),
    GIT_CONFIG_GLOBAL: join(runTmp, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: WORKER_IDENTITY.name,
    GIT_AUTHOR_EMAIL: WORKER_IDENTITY.email,
    GIT_COMMITTER_NAME: WORKER_IDENTITY.name,
    GIT_COMMITTER_EMAIL: WORKER_IDENTITY.email,
    CI: "true",
    GOCACHE: join(runTmp, "go-cache"),
    GOMODCACHE: join(runTmp, "go-mod"),
    GRADLE_USER_HOME: join(runTmp, "gradle"),
  });
  assert.deepEqual(WORKER_IDENTITY, { name: "factory worker", email: "worker@factory.invalid" });
  // The id is qualified by the project: a bare run id is every factory's.
  for (const bad of ["", "r1 x", "-r1", "r1\nFACTORY_RUN=r2", "r0001", "Demo.r0001", "demo.x0001", "demo.r1", ".r0001"]) {
    assert.throws(() => workerEnv({ runTmp }, bad), { name: "FactoryError", code: "bad-run-id" }, bad);
  }
});

test("workerEnv sets CI and the Go and Gradle caches in the run's temp folder", (t) => {
  const runTmp = join(tempDir(t), ".factory-worktrees/demo/r0001.tmp");
  const env = workerEnv({ runTmp }, "demo.r0001");
  assert.equal(env.CI, "true");
  assert.equal(env.GOCACHE, join(runTmp, "go-cache"));
  assert.equal(env.GOMODCACHE, join(runTmp, "go-mod"));
  assert.equal(env.GRADLE_USER_HOME, join(runTmp, "gradle"));
});

test("the exec deny: credential programs and gh wherever they are, not /usr/bin/security or git", (t) => {
  const sp = paths(tempDir(t));
  const profile = sandboxProfile(sp, claudeRules(sp));
  const rules = block(profile, "(deny process-exec").matchAll(/\(regex #"(.*)"\)/g);
  const regexes = [...rules].map((m) => new RegExp(m[1]!));
  const denied = (path: string): boolean => regexes.some((re) => re.test(path));
  for (const path of [
    "/opt/homebrew/opt/git/libexec/git-core/git-credential-osxkeychain",
    "/usr/local/bin/docker-credential-desktop",
    "/opt/homebrew/Cellar/gh/2.94.0/bin/gh",
    "/usr/local/bin/gh",
    "/Users/someone/go/bin/gh",
    "/Users/someone/.local/bin/gh",
    "/Users/someone/.factory-worktrees/demo/r0001/node_modules/.bin/docker-credential-x",
  ]) {
    assert.ok(denied(path), path);
  }
  const allowed = ["/usr/bin/security", "/Library/Developer/CommandLineTools/usr/bin/git", "/opt/homebrew/bin/ghc"];
  allowed.push("/opt/homebrew/bin/ghq", "/Users/someone/bin/agh", "/Users/someone/gh/tool");
  for (const path of allowed) {
    assert.ok(!denied(path), path);
  }
});

test("refuses a relative path", (t) => {
  const home = tempDir(t);
  assert.throws(() => sandboxProfile({ ...paths(home), extraWritable: ["scratch"] }, claudeRules(paths(home))), {
    name: "FactoryError",
    code: "sandbox-path",
  });
});

/** Rules of no engine: nothing but what each test sets. */
function synthetic(o: { ownerPrivate?: string[]; execDenied?: readonly string[]; sandbox?: Partial<EngineSandbox> } = {}): ProfileRules {
  return {
    ownerPrivate: o.ownerPrivate ?? [],
    execDenied: o.execDenied ?? [],
    sandbox: {
      writable: [],
      allowBack: [],
      readOnly: { literals: [], subpaths: [], except: [] },
      denied: [],
      ...o.sandbox,
    },
  };
}

test("synthetic rules: no readOnly block when it is empty; a denied, an execDenied and two excepts where they go", (t) => {
  const home = tempDir(t);
  const sp = paths(home);
  const bare = sandboxProfile(sp, synthetic());
  assert.equal(bare.match(/^\(deny file-write\*$/m), null, bare);
  assert.ok(!bare.includes("(allow file-write* (subpath"), bare);

  const profile = sandboxProfile(
    sp,
    synthetic({
      execDenied: ["/synthetic-tool$"],
      sandbox: {
        denied: [join(home, "Library/Keychains")],
        readOnly: { literals: [join(home, "ro")], subpaths: [], except: [join(home, "ro/a"), join(home, "ro/b")] },
      },
    }),
  );
  const deny = block(profile, "(deny file-read* file-write*");
  assert.ok(deny.includes(`(subpath ${sbplString(join(home, "Library/Keychains"))})`), deny);
  assert.ok(block(profile, "(deny process-exec").includes('(regex #"/synthetic-tool$")'), profile);
  const readOnly = block(profile, "(deny file-write*");
  assert.ok(readOnly.includes(`(literal ${sbplString(join(home, "ro"))})`), readOnly);
  for (const name of ["ro/a", "ro/b"]) {
    const back = `\n(allow file-write* (subpath ${sbplString(join(home, name))}))\n`;
    assert.ok(profile.includes(back), `${name}:\n${profile}`);
    assert.ok(profile.indexOf(readOnly) < profile.indexOf(back), profile);
  }
});

test("an exec pattern that would break the profile's #\"…\" is refused, never escaped", (t) => {
  const sp = paths(tempDir(t));
  for (const pattern of ['/a"b$', "/a\nb$", "/a\rb$", "/a\0b$", "/ab\\", "/ab\\\\\\"]) {
    assert.throws(() => sandboxProfile(sp, synthetic({ execDenied: [pattern] })), { code: "internal-error" }, JSON.stringify(pattern));
  }
  // A backslash that escapes the next character is the pattern's own (Claude's `\.`).
  assert.ok(sandboxProfile(sp, synthetic({ execDenied: ["/\\.local/x$", "/a\\\\$", "/a\\\\"] })).includes('(regex #"/\\.local/x$")'));
  for (const engine of ENGINES) {
    assert.doesNotThrow(() => sandboxProfile(sp, synthetic({ execDenied: engine.execPatterns })), engine.name);
  }
});

test("a Copilot worker's profile: the Keychains and S26's places denied, its home and settings read-only, Claude's programs denied", (t) => {
  const home = tempDir(t);
  const sp = paths(home);
  const r = runOf(sp);
  const profile = sandboxProfile(sp, copilotRules(r, layoutOf(sp)));
  const real = (path: string): string => sbplString(realpathLoose(path));

  const writable = block(profile, "(allow file-write*");
  for (const item of [`(subpath ${real(sp.clone)})`, `(subpath ${real(sp.runTmp)})`, '(literal "/dev/null")', '(regex #"^/dev/fd/")']) {
    assert.ok(writable.includes(item), `${item}:\n${writable}`);
  }
  for (const place of [workerClaudeDir(home), ...claudeWritable(home)]) {
    assert.ok(!writable.includes(real(place)), `${place} is writable:\n${writable}`);
  }
  assert.ok(!profile.includes(real(workerClaudeDir(home))), "nothing of the workers' Claude folder");
  assert.ok(!profile.includes(real(join(home, ".local/state/claude/locks"))), "nothing of Claude's locks");

  const deny = block(profile, "(deny file-read* file-write*");
  assert.ok(deny.includes(`(subpath ${real(join(home, "Library/Keychains"))})`), deny);
  const s26 = [...claudeEngine.ownerPrivate(home), ...copilotEngine.ownerPrivate(home)];
  assert.equal(s26.length, 7);
  for (const place of s26) {
    const item = place.endsWith("*") ? `(prefix ${real(place.slice(0, -1))})` : `(subpath ${real(place)})`;
    assert.ok(deny.includes(item), `${item}:\n${deny}`);
  }
  // Nothing allowed back after the denies but the worker's own two folders.
  assert.equal(block(profile, "(allow file-read* file-write*").trim().split("\n").length, 3, profile);

  const readOnly = block(profile, "(deny file-write*");
  const homeDir = copilotHome(sp.runTmp);
  assert.ok(readOnly.includes(`(literal ${real(homeDir)})`), readOnly);
  assert.ok(readOnly.includes(`(literal ${real(join(homeDir, "settings.json"))})`), readOnly);
  for (const file of copilotStage(r, "")) assert.ok(!file.readOnly || readOnly.includes(`(literal ${real(file.path)})`), file.path);
  assert.ok(!profile.includes("plugins/store"), "no plugin state allowed back");
  assert.equal(profile.match(/^\(allow file-write\* \(subpath/m), null, "no readOnly.except");

  const exec = block(profile, "(deny process-exec");
  for (const pattern of claudeEngine.execPatterns) assert.ok(exec.includes(`(regex #"${pattern}")`), `${pattern}:\n${exec}`);
  for (const pattern of copilotEngine.execPatterns) assert.ok(!exec.includes(`(regex #"${pattern}")`), `${pattern}:\n${exec}`);
});
