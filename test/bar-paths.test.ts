import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changedPaths, globMatch, instructionLinks, instructionPath, linkedPath, pathClass } from "../src/bar/paths.ts";
import type { PathClass } from "../src/bar/paths.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { pinnedGit } from "../src/lib/pinned-git.ts";
import type { PinnedGit } from "../src/lib/pinned-git.ts";
import { run } from "../src/lib/proc.ts";
import { gitEnv, tempHome, tempRepo } from "./helpers/tmp.ts";

/*
 * The path classes (spec 5.7 item 5; S68; 10.1 #22's classes; R185, R186, R192, R196; review D;
 * amendment T42 e2 to e4): `pathClass` over fixed paths, and `changedPaths` and `instructionLinks`
 * over temporary repos built through git's index.
 */

const PLAIN = ["100644", "100644"];
const classOf = (path: string, modes: readonly string[] = PLAIN, prompt: readonly string[] = []): PathClass =>
  pathClass(path, modes, prompt);

function classes(paths: readonly string[], expected: PathClass, prompt: readonly string[] = []): void {
  for (const p of paths) assert.equal(classOf(p, PLAIN, prompt), expected, p);
}

describe("pathClass (10.1 #22's classes)", () => {
  test("docs", () => {
    classes(
      [
        "docs/a.md",
        "README.md",
        "notes.txt",
        "LICENSE",
        "LICENSE-MIT",
        "LICENSE-APACHE",
        "README",
        "COPYING",
        "NOTICE",
        "docs/a.rst",
        "guide.adoc",
        "docs/img/a.png",
      ],
      "doc",
    );
  });

  test("tests, at the top level and below it (review D, D1)", () => {
    classes(
      [
        "test/a.ts",
        "src/x/__tests__/a.ts",
        "a.test.ts",
        "a_test.go",
        "spec/models/user_spec.rb",
        "src/test/java/a/ATest.java",
        "packages/a/tests/test_x.py",
        "services/b/src/test/java/a/ATest.java",
        "packages/a/spec/x_spec.rb",
      ],
      "test",
    );
  });

  test("linkedPath matches a link's target at or under it in any letter case, never a sibling sharing its prefix", () => {
    assert.equal(linkedPath(["Words/System.md"], ["words"]), true);
    assert.equal(linkedPath(["words/system.md"], ["Words"]), true);
    assert.equal(linkedPath(["WORDS"], ["words"]), true);
    assert.equal(linkedPath(["wordsmith/a.md", "word"], ["words"]), false);
  });

  test("code (R186; review D, D1, D3; amendment e4)", () => {
    classes(
      [
        "src/a.ts",
        "CMakeLists.txt",
        "requirements-dev.txt",
        "test-requirements.txt",
        "constraints.txt",
        "package.json",
        "docs/requirements.txt",
        "dev-requirements.txt",
        "upper-constraints.txt",
        "docs/rtd-requirements.txt",
        "docs/requirements/rtd.txt",
        "config/allowed_hosts.txt",
        "test/fixtures/a.json",
        "packages/a/test/x.ts",
        "packages/a/tests/conftest.py",
        "src/main/java/com/acme/test/Util.java",
        "django/test/client.py",
        "src/spec/unit.ts",
        "app/controllers/test/sessions_controller.rb",
        "spring-test/src/main/java/org/springframework/test/context/junit4/AbstractJUnit4SpringContextTests.java",
        "ab_test.py",
        "docs/a.svg",
        "x/test/main/spec/a_spec.rb",
      ],
      "code",
    );
  });

  test("doc-like names on code (R185; review C, A1; review D, d2)", () => {
    classes(
      [
        "src/license.ts",
        "src/LicenseValidator.java",
        "lib/changelog.js",
        "src/readme_renderer.py",
        "README.sh",
        "license.py",
        "readme-gen",
        "license-check",
        "changelog-update",
        "LICENSE-Apache-2.0",
        "docs/package.json",
        "docs/build.sh",
        "docs/conf.py",
        "docs/Makefile",
        "api/spec/openapi.yaml",
      ],
      "code",
    );
  });

  test("instruction files are code (review C, M1, M2), and a security.prompt-files glob makes one", () => {
    const files = [
      "skills/x/SKILL.md",
      "Skills/X.MD",
      "roles/builder.md",
      "templates/a.md",
      "prompts/a.txt",
      ".claude/x.md",
      ".github/a.md",
      "docs/.hidden/a.md",
      "AGENTS.md",
      "sub/CLAUDE.md",
      "sub/claude.local.md",
      "GEMINI.md",
      "commands/a.md",
      "agents/a.md",
      "src/prompts/a.md",
      "plugins/p/skills/s/SKILL.md",
      "defaults/factory.md",
      "defaults/a.txt",
      "sub/Factory.MD",
    ];
    classes(files, "code");
    for (const p of files) assert.ok(instructionPath(p, []), p);
    assert.equal(classOf("docs/llm/a.md"), "doc");
    assert.equal(instructionPath("docs/llm/a.md", []), false);
    assert.equal(classOf("docs/llm/a.md", PLAIN, ["docs/llm/**"]), "code");
    assert.equal(classOf("Docs/LLM/A.md", PLAIN, ["docs/llm/**"]), "code");
    assert.ok(instructionPath("docs/llm/a.md", ["docs/llm/**"]));
  });

  test("a path holding a character outside printable ASCII is code (review D, D2)", () => {
    classes(["ſkills/x/SKILL.md", "agentſ.md", "docs/naïve.md", "docs/\uFFFD.md", "docs/a\tb.md"], "code");
  });

  test("only a plain file's mode makes a doc or a test", () => {
    for (const mode of ["100755", "120000", "160000"]) {
      assert.equal(classOf("docs/a.md", ["100644", mode]), "code", mode);
      assert.equal(classOf("docs/a.md", [mode, "100644"]), "code", mode);
    }
    assert.equal(classOf("test/a.ts", ["100644", "100755"]), "code");
    assert.equal(classOf("docs/a.md", ["000000", "100644"]), "doc");
    assert.equal(classOf("docs/a.md", ["100644", "000000"]), "doc");
    assert.equal(classOf("test/a.ts", ["000000", "100644"]), "test");
  });
});

describe("globMatch", () => {
  test("* and ? within a part, ** any number of parts, both sides lowercased", () => {
    assert.ok(globMatch("docs/llm/**", "docs/llm/a.md"));
    assert.ok(globMatch("docs/llm/**", "docs/llm/x/y/a.md"));
    assert.ok(globMatch("**/prompt.md", "prompt.md"));
    assert.ok(globMatch("**/prompt.md", "a/b/prompt.md"));
    assert.ok(globMatch("docs/*.md", "DOCS/A.MD"));
    assert.ok(globMatch("docs/?.md", "docs/a.md"));
    assert.ok(!globMatch("docs/*.md", "docs/x/a.md"));
    assert.ok(!globMatch("docs/?.md", "docs/ab.md"));
    assert.ok(globMatch("docs/agent-guide.md", "docs/agent-guide.md"));
    assert.ok(!globMatch("docs/agent-guide.md", "docs/agent-guide.md.bak"));
  });
});

/** A temp repo whose commits are built through git's index; reads through `pinnedGit`. */
interface Repo {
  repo: string;
  home: string;
  env: NodeJS.ProcessEnv;
  g: PinnedGit;
  git: (...args: string[]) => string;
  /** A commit on `parent` (or on the empty tree) with each change: an entry, or null to remove the path. */
  commit: (parent: string | undefined, changes: Record<string, Entry | null>, rawPaths?: { path: Buffer; text: string }[]) => string;
}
type Entry = { mode: "100644" | "100755" | "120000"; text: string } | { mode: "160000"; sha: string };

function repoOf(t: TestContext): Repo {
  const home = tempHome(t);
  const repo = tempRepo(t, home);
  const env = gitEnv(home);
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", repo, ...args], { env, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  const blob = (text: string): string =>
    execFileSync("git", ["-C", repo, "hash-object", "-w", "--stdin"], { env, input: text, encoding: "utf8" }).trim();
  const ZERO = "0".repeat(40);
  const commit: Repo["commit"] = (parent, changes, rawPaths = []) => {
    if (parent === undefined) git("read-tree", "--empty");
    else git("read-tree", parent);
    const lines: Buffer[] = [];
    for (const [path, e] of Object.entries(changes)) {
      const line = e === null ? `0 ${ZERO}\t${path}\n` : `${e.mode} ${e.mode === "160000" ? e.sha : blob(e.text)}\t${path}\n`;
      lines.push(Buffer.from(line));
    }
    for (const r of rawPaths) lines.push(Buffer.concat([Buffer.from(`100644 ${blob(r.text)}\t`), r.path, Buffer.from("\n")]));
    execFileSync("git", ["-C", repo, "update-index", "--index-info"], { env, input: Buffer.concat(lines) });
    const tree = git("write-tree");
    return git("commit-tree", tree, ...(parent === undefined ? [] : ["-p", parent]), "-m", "a commit");
  };
  return { repo, home, env, g: pinnedGit(repo, env), git, commit };
}

const isRefusal =
  (code: string) =>
  (e: unknown): boolean => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code, e.message);
    assert.equal(e.exitCode, 65);
    return true;
  };

const file = (text: string): Entry => ({ mode: "100644", text });
const link = (target: string): Entry => ({ mode: "120000", text: target });

describe("changedPaths (R192)", () => {
  test("a rename from src/a.ts to docs/a.ts lists both, so the range is code", (t) => {
    const r = repoOf(t);
    const base = r.commit(r.git("rev-parse", "HEAD"), { "src/a.ts": file("export const a = 1;\n") });
    const head = r.commit(base, { "src/a.ts": null, "docs/a.ts": file("export const a = 1;\n") });
    const paths = changedPaths(r.g, r.repo, base, head);
    assert.deepEqual(paths.map((p) => p.path).sort(), ["docs/a.ts", "src/a.ts"]);
    assert.deepEqual(paths.find((p) => p.path === "src/a.ts")?.modes, ["100644", "000000"]);
    assert.ok(paths.some((p) => pathClass(p.path, p.modes, []) === "code"));
  });

  test("a path that isn't UTF-8 comes back holding U+FFFD, and is code", (t) => {
    const r = repoOf(t);
    const base = r.git("rev-parse", "HEAD");
    const head = r.commit(base, {}, [{ path: Buffer.from([0x64, 0x6f, 0x63, 0x73, 0x2f, 0xff, 0x2e, 0x6d, 0x64]), text: "x\n" }]);
    const paths = changedPaths(r.g, r.repo, base, head);
    assert.equal(paths.length, 1);
    assert.equal(paths[0]?.path, "docs/\uFFFD.md");
    assert.equal(pathClass(paths[0]?.path ?? "", paths[0]?.modes ?? [], []), "code");
  });

  test("a base that isn't an OID, or isn't in the repo, is ancestry-unknown", (t) => {
    const r = repoOf(t);
    const head = r.git("rev-parse", "HEAD");
    assert.throws(() => changedPaths(r.g, r.repo, "HEAD", head), isRefusal("ancestry-unknown"));
    assert.throws(() => changedPaths(r.g, r.repo, head, "--output=x"), isRefusal("ancestry-unknown"));
    assert.throws(() => changedPaths(r.g, r.repo, "0123456789abcdef0123456789abcdef01234567", head), isRefusal("ancestry-unknown"));
  });

  test("a gitlink bump a .gitmodules ignore = all would hide is listed (160000)", (t) => {
    const r = repoOf(t);
    const gitmodules = '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n';
    writeFileSync(join(r.repo, ".gitmodules"), gitmodules);
    const base = r.commit(r.git("rev-parse", "HEAD"), { ".gitmodules": file(gitmodules), sub: { mode: "160000", sha: "1".repeat(40) } });
    const head = r.commit(base, { sub: { mode: "160000", sha: "2".repeat(40) }, "docs/a.md": file("x\n") });
    r.git("read-tree", head);
    const plain = run("git", ["-C", r.repo, "diff", "--raw", "--no-renames", "-z", base, head], { env: r.env });
    assert.ok(!plain.stdout.includes("sub"), "without the override, git hides the gitlink");
    const paths = changedPaths(r.g, r.repo, base, head);
    assert.deepEqual(paths.map((p) => p.path).sort(), ["docs/a.md", "sub"]);
    assert.deepEqual(paths.find((p) => p.path === "sub")?.modes, ["160000", "160000"]);
  });

  test("so is one the owner's diff.ignoreSubmodules = all would hide", (t) => {
    const r = repoOf(t);
    appendFileSync(join(r.home, ".gitconfig"), "[diff]\n\tignoreSubmodules = all\n");
    const base = r.commit(r.git("rev-parse", "HEAD"), { sub: { mode: "160000", sha: "1".repeat(40) } });
    const head = r.commit(base, { sub: { mode: "160000", sha: "2".repeat(40) }, "docs/a.md": file("x\n") });
    const plain = run("git", ["-C", r.repo, "diff", "--raw", "--no-renames", "-z", base, head], { env: r.env });
    assert.ok(!plain.stdout.includes("sub"), "without the override, git hides the gitlink");
    assert.deepEqual(changedPaths(r.g, r.repo, base, head).map((p) => p.path).sort(), ["docs/a.md", "sub"]);
  });

  test("a replace ref showing a docs-only fake for the head is ignored (review D, D4)", (t) => {
    const r = repoOf(t);
    const base = r.git("rev-parse", "HEAD");
    const head = r.commit(base, { "src/x.ts": file("export {};\n") });
    const fake = r.commit(base, { "docs/a.md": file("x\n") });
    r.git("replace", head, fake);
    const plain = run("git", ["-C", r.repo, "diff", "--raw", "--no-renames", "-z", base, head], { env: r.env });
    assert.ok(plain.stdout.includes("docs/a.md"), "without the pin, git follows the replace ref");
    assert.deepEqual(changedPaths(r.g, r.repo, base, head).map((p) => p.path), ["src/x.ts"]);
  });

  test("a failed git diff is ancestry-unknown", (t) => {
    const r = repoOf(t);
    const head = r.git("rev-parse", "HEAD");
    const g: PinnedGit = { ...r.g, read: () => ({ status: 128, stdout: "", stderr: "fatal: broken\n" }) };
    assert.throws(() => changedPaths(g, r.repo, head, head), isRefusal("ancestry-unknown"));
  });
});

describe("instructionLinks (R196; review D, d3; amendment e2, e3)", () => {
  const at = (r: Repo, changes: Record<string, Entry | null>): string => r.commit(r.git("rev-parse", "HEAD"), changes);

  test("CLAUDE.md linking to docs/agent-guide.md gives that target; .claude/agents linking to ../handbook gives handbook", (t) => {
    const r = repoOf(t);
    const sha = at(r, {
      "CLAUDE.md": link("docs/agent-guide.md"),
      "docs/agent-guide.md": file("x\n"),
      ".claude/agents": link("../handbook"),
      "handbook/a.md": file("x\n"),
    });
    const l = instructionLinks(r.g, r.repo, sha, []);
    assert.deepEqual([...l.targets].sort(), ["docs/agent-guide.md", "handbook"]);
    assert.deepEqual(l.unfollowed, []);
  });

  test("a folder link named as an instruction folder (skills) is taken; empty parts drop like . (e2, e3)", (t) => {
    const r = repoOf(t);
    const sha = at(r, {
      skills: link("docs/skills-src"),
      ".claude/agents": link("../handbook/"),
      "AGENTS.md": link("docs//./agent-guide.md"),
    });
    const l = instructionLinks(r.g, r.repo, sha, []);
    assert.deepEqual([...l.targets].sort(), ["docs/agent-guide.md", "docs/skills-src", "handbook"]);
    assert.deepEqual(l.unfollowed, []);
  });

  for (const [what, changes, unfollowed] of [
    ["an absolute target", { "CLAUDE.md": link("/etc/x") }, "CLAUDE.md"],
    ["a target above the top", { "sub/CLAUDE.md": link("../../x") }, "sub/CLAUDE.md"],
    ["a target outside ASCII", { "CLAUDE.md": link("docs/naïve.md") }, "CLAUDE.md"],
    ["an empty target", { "CLAUDE.md": link("") }, "CLAUDE.md"],
    ["a target through a link", { "CLAUDE.md": link("docs/l/guide.md"), "docs/l": link("../other") }, "CLAUDE.md"],
    ["a target that is a link", { "CLAUDE.md": link("docs/l"), "docs/l": link("../other") }, "CLAUDE.md"],
    ["a target through a submodule", { "CLAUDE.md": link("docs/l/guide.md"), "docs/l": { mode: "160000", sha: "1".repeat(40) } }, "CLAUDE.md"],
    ["a link whose own path is outside ASCII", { "agentſ.md": link("docs/a.md") }, "agentſ.md"],
    ["a target through a link and back out by ..", { "CLAUDE.md": link("l/../guide.md"), l: link("sub/deeper") }, "CLAUDE.md"],
    [
      "a target through a submodule and back out by ..",
      { "CLAUDE.md": link("docs/l/../guide.md"), "docs/l": { mode: "160000", sha: "1".repeat(40) } },
      "CLAUDE.md",
    ],
  ] as const) {
    test(`${what} is unfollowed`, (t) => {
      const r = repoOf(t);
      const l = instructionLinks(r.g, r.repo, at(r, changes), []);
      assert.deepEqual(l.unfollowed, [unfollowed]);
      assert.deepEqual(l.targets, []);
    });
  }

  test("a target through a followed folder link and back out by .. is unfollowed, the folder link still followed", (t) => {
    const r = repoOf(t);
    const sha = at(r, { ".claude/agents": link("../handbook"), ".claude/skills": link("agents/../notes") });
    assert.deepEqual(instructionLinks(r.g, r.repo, sha, []), { targets: ["handbook"], unfollowed: [".claude/skills"] });
  });

  for (const glob of ["llm/*.md", "llm/system.md", "./llm/*.md"]) {
    test(`a folder link above the prompt-files glob ${glob} is taken`, (t) => {
      const r = repoOf(t);
      const sha = at(r, { llm: link("words"), "words/system.md": file("x\n") });
      assert.deepEqual(instructionLinks(r.g, r.repo, sha, [glob]), { targets: ["words"], unfollowed: [] });
    });
  }

  test("a link at docs/a.md, not an instruction path, is in neither; one a prompt-files glob names is followed", (t) => {
    const r = repoOf(t);
    const sha = at(r, { "docs/a.md": link("../src/x.md") });
    assert.deepEqual(instructionLinks(r.g, r.repo, sha, []), { targets: [], unfollowed: [] });
    assert.deepEqual(instructionLinks(r.g, r.repo, sha, ["docs/*.md"]), { targets: ["src/x.md"], unfollowed: [] });
  });

  test("a tree read that fails is ancestry-unknown", (t) => {
    const r = repoOf(t);
    const head = r.git("rev-parse", "HEAD");
    const g: PinnedGit = { ...r.g, read: () => ({ status: 128, stdout: "", stderr: "fatal: broken\n" }) };
    assert.throws(() => instructionLinks(g, r.repo, head, []), isRefusal("ancestry-unknown"));
    assert.throws(() => instructionLinks(r.g, r.repo, "0123456789abcdef0123456789abcdef01234567", []), isRefusal("ancestry-unknown"));
    assert.throws(() => instructionLinks(r.g, r.repo, "HEAD", []), isRefusal("ancestry-unknown"));
  });
});
