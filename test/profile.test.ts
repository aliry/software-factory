import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { claudeWritable, sandboxProfile, sbplString } from "../src/run/profile.ts";
import type { SandboxPaths } from "../src/run/profile.ts";
import { tempDir } from "./helpers/tmp.ts";

/** The paths of run r0001 of project demo, all under `home`. */
function paths(home: string): SandboxPaths {
  return {
    home,
    clone: join(home, ".factory-worktrees/demo/r0001"),
    runTmp: join(home, ".factory-worktrees/demo/r0001.tmp"),
    workerClaudeDir: join(home, ".config/software-factory/claude"),
    repo: join(home, "code/demo"),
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
  const profile = sandboxProfile({ ...paths(home), workspace });
  assert.ok(profile.includes(`(subpath "${home}/my \\"odd\\" sp\\\\ace")`), profile);
});

test("realpaths a symlinked path", (t) => {
  const home = tempDir(t);
  const target = tempDir(t);
  const link = join(home, "linked-repo");
  symlinkSync(target, link);
  const profile = sandboxProfile({ ...paths(home), repo: link, extraDenyRead: [join(link, "not-yet/there")] });
  assert.ok(profile.includes(`(deny file-write* (subpath ${sbplString(target)}))`), profile);
  assert.ok(profile.includes(`(subpath ${sbplString(join(target, "not-yet/there"))})`), profile);
  assert.ok(!profile.includes(link), "the symlink's own path stays out of the profile");
});

test("realpaths /var to /private/var", (t) => {
  const home = tempDir(t);
  assert.ok(home.startsWith("/private/var/"), `temp folders live under /private/var here: ${home}`);
  const profile = sandboxProfile(paths(home.replace(/^\/private\/var\//, "/var/")));
  assert.ok(profile.includes(`(subpath ${sbplString(join(home, "factories/demo"))})`), profile);
  assert.ok(!/"\/var\//.test(profile), profile);
});

test("rule order", (t) => {
  const home = tempDir(t);
  mkdirSync(join(home, "code/demo"), { recursive: true });
  const profile = sandboxProfile(paths(home));
  const blocks = [
    /^\(version 1\)$/m,
    /^\(allow default\)$/m,
    /^\(deny file-write\*\)$/m,
    /^\(allow file-write\*$/m,
    /^\(deny file-read\* file-write\*$/m,
    /^\(allow file-read\* file-write\*$/m,
    /^\(allow file-read-metadata$/m,
    /^\(deny file-write\* \(subpath /m,
    /^\(deny process-exec \(regex #"\/git-credential-\[\^\/\]\*\$"\)\)$/m,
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
  const profile = sandboxProfile(p);
  const deny = block(profile, "(deny file-read* file-write*");
  const allow = block(profile, "(allow file-read* file-write*");
  assert.ok(deny.includes(`(subpath ${sbplString(join(home, ".config/software-factory"))})`), deny);
  assert.ok(profile.indexOf(deny) < profile.indexOf(allow));
  for (const dir of [p.clone, p.runTmp, p.workerClaudeDir]) {
    assert.ok(allow.includes(`(subpath ${sbplString(dir)})`), allow);
  }
});

test("the folders above the worker's own may be stat'd, not read", (t) => {
  const home = tempDir(t);
  const p = paths(home);
  const profile = sandboxProfile(p);
  const stat = block(profile, "(allow file-read-metadata");
  for (const dir of [p.worktreesRoot, join(p.worktreesRoot, "demo"), join(home, ".config/software-factory"), home]) {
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
  const profile = sandboxProfile(p);
  const writable = block(profile, "(allow file-write*");
  for (const dir of [p.clone, p.runTmp, p.workerClaudeDir, "/private/tmp", "/private/var/folders"]) {
    assert.ok(writable.includes(`(subpath ${sbplString(dir)})`), `${dir} in:\n${writable}`);
  }
  for (const dir of [".npm", ".cache", "scratch", ...claudeWritable(home).map((d) => d.slice(home.length + 1))]) {
    assert.ok(writable.includes(`(subpath ${sbplString(join(home, dir))})`), `${dir} in:\n${writable}`);
  }
  for (const dev of ["/dev/null", "/dev/zero", "/dev/dtracehelper", "/dev/ptmx"]) {
    assert.ok(writable.includes(`(literal "${dev}")`), writable);
  }
  assert.ok(writable.includes(`(regex #"^/dev/tty")`) && writable.includes(`(regex #"^/dev/fd/")`), writable);

  const deny = block(profile, "(deny file-read* file-write*");
  for (const dir of [p.workspace, p.factoriesRoot, p.worktreesRoot, p.pluginRoot, ...p.extraDenyRead]) {
    assert.ok(deny.includes(`(subpath ${sbplString(dir)})`), `${dir} in:\n${deny}`);
  }
  for (const dir of [".claude", ".config/software-factory", ".ssh", ".config/git/credentials", ".config/gh"]) {
    assert.ok(deny.includes(`(subpath ${sbplString(join(home, dir))})`), `${dir} in:\n${deny}`);
  }
  for (const file of [".claude.json", ".claude.json.backup", ".git-credentials", ".netrc"]) {
    assert.ok(deny.includes(`(literal ${sbplString(join(home, file))})`), `${file} in:\n${deny}`);
  }
});

test("claudeWritable: the Keychains, the caches and the version locks, never the binary's folder", () => {
  const home = "/Users/someone";
  assert.deepEqual(claudeWritable(home), [
    "/Users/someone/Library/Keychains",
    "/Users/someone/Library/Caches",
    "/Users/someone/.local/state/claude/locks",
  ]);
  for (const dir of claudeWritable(home)) {
    assert.ok(!dir.startsWith("/Users/someone/.local/share/claude"), dir);
    assert.ok(!"/Users/someone/.local/share/claude/versions/2.1.330".startsWith(dir), dir);
  }
});

test("refuses a relative path", (t) => {
  const home = tempDir(t);
  assert.throws(() => sandboxProfile({ ...paths(home), extraWritable: ["scratch"] }), {
    name: "FactoryError",
    code: "sandbox-path",
  });
});
