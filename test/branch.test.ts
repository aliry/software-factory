import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { USAGE, parseBranchArgs } from "../src/branch/cli.ts";
import { isStopped } from "../src/work/status-file.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { layout } from "../src/lib/paths.ts";
import { run, runOk } from "../src/lib/proc.ts";
import { runBin } from "./helpers/cli.ts";
import { PROJECT, factory } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv, tempDir, tempRepo } from "./helpers/tmp.ts";
import { writeFactoryVersion } from "../src/upgrade/state.ts";

/** A test factory whose integration worktree, `<worktreesRoot>/<project>/integration`, is on a detached HEAD. */
interface BranchFactory extends Factory {
  integration: string;
  /** git in the integration worktree, with no pin: what a test reads back. */
  inI: (...args: string[]) => string;
}

function branchFactory(t: TestContext): BranchFactory {
  const f = factory(t);
  const integration = join(f.worktreesRoot, PROJECT, "integration");
  f.git("worktree", "add", "-q", "--detach", integration, "main");
  const inI = (...args: string[]): string =>
    runOk("git", ["-C", integration, ...args], {
      env: gitEnv(f.home),
    }).stdout.trim();
  return { ...f, integration, inI };
}

/** A commit on the repo's main, made in the main checkout, so main is ahead of the integration worktree. */
function advanceMain(f: Factory, file = "later.md"): string {
  writeFileSync(join(f.repo, file), "# later\n");
  f.git("add", file);
  f.git("commit", "-q", "-m", `add ${file}`);
  return f.git("rev-parse", "main");
}

/** A folder holding a `git` that touches `marker` and fails: on the PATH first, it shows whether any git ran. */
function gitTrap(t: TestContext): { path: string; marker: string } {
  const dir = tempDir(t);
  const marker = join(dir, "git-ran");
  writeFileSync(join(dir, "git"), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, {
    mode: 0o755,
  });
  return { path: dir, marker };
}

function branchBin(f: Factory, args: string[], env: NodeJS.ProcessEnv = f.env, cwd = f.workspace) {
  return runBin("factory-branch", args, { env, cwd });
}

/** Every ref of the repo and the integration worktree's HEAD: what a refusal must leave as it was. */
function state(f: BranchFactory): string {
  const refs = f.git("for-each-ref", "--format=%(refname) %(objectname)");
  const head = run("git", ["-C", f.integration, "rev-parse", "HEAD"], {
    env: gitEnv(f.home),
  }).stdout.trim();
  const branch = run("git", ["-C", f.integration, "branch", "--show-current"], {
    env: gitEnv(f.home),
  }).stdout.trim();
  return `${refs}\nI ${head} ${branch}`;
}

test("a slug creates work/<slug> at the main branch's head and switches the integration worktree to it", (t) => {
  const f = branchFactory(t);
  const main = advanceMain(f);
  const r = branchBin(f, ["samplework"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `work/samplework: created from main at ${main.slice(0, 7)}\n`);
  assert.equal(f.git("rev-parse", "refs/heads/work/samplework"), main);
  assert.equal(f.inI("branch", "--show-current"), "work/samplework");
  assert.equal(f.inI("rev-parse", "HEAD"), main);
  assert.equal(f.inI("status", "--porcelain"), "");
  // The main checkout stays on main, where it was.
  assert.equal(f.git("symbolic-ref", "--short", "HEAD"), "main");
});

test("--workspace names the workspace from another folder, and main-branch names the start", (t) => {
  const f = branchFactory(t);
  f.git("branch", "trunk", "main");
  const md = join(f.workspace, "factory.md");
  writeFileSync(md, readFileSync(md, "utf8").replace("```factory\n", "```factory\nmain-branch: trunk\n"));
  advanceMain(f);
  const trunk = f.git("rev-parse", "trunk");
  const r = branchBin(f, ["--workspace", f.workspace, "other"], f.env, f.home);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `work/other: created from trunk at ${trunk.slice(0, 7)}\n`);
  assert.equal(f.git("rev-parse", "refs/heads/work/other"), trunk);
});

test("parseBranchArgs takes one slug and --workspace, and nothing else", () => {
  assert.deepEqual(parseBranchArgs(["samplework"], "/samples/cwd"), {
    slug: "samplework",
    workspace: "/samples/cwd",
  });
  assert.deepEqual(parseBranchArgs(["a1", "--workspace", "w"], "/samples/cwd"), {
    slug: "a1",
    workspace: "/samples/cwd/w",
  });
  const usage = (e: unknown): boolean => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64;
  for (const argv of USAGE_ERRORS) assert.throws(() => parseBranchArgs(argv, "/samples/cwd"), usage, argv.join(" "));
});

/** What factory-branch refuses (64) before anything else: a bad slug, a second one, any option but --workspace. */
const USAGE_ERRORS: readonly string[][] = [
  [],
  ["Bad-1"],
  ["unrecorded"],
  [""],
  ["work/a"],
  ["a", "b"],
  ["--force", "a"],
  ["a", "--force"],
  ["-f", "a"],
  ["-C", "/tmp", "a"],
  ["a", "-C", "/tmp"],
  ["-c", "core.hooksPath=/tmp", "a"],
  ["a", "--no-create"],
  ["a", "--ignore-other-worktrees"],
  ["a", "--orphan"],
  ["a", "--track"],
  ["a", "--detach"],
  ["a", "main"],
  ["a", "refs/heads/main"],
  ["a", "--", "b"],
  ["--", "--force"],
  ["--end-of-options", "a"],
  ["a", "--workspace"],
  ["a", "--workspace", ""],
  ["a", "--workspace=/tmp", "--work", "a"],
  ["--help"],
];

test("every argument but one slug and --workspace exits 64 with the usage, and runs no git", (t) => {
  const f = branchFactory(t);
  const trap = gitTrap(t);
  const env = { ...f.env, PATH: `${trap.path}:${f.env.PATH ?? ""}` };
  const before = state(f);
  for (const argv of USAGE_ERRORS) {
    const r = branchBin(f, argv, env);
    assert.equal(r.status, 64, argv.join(" "));
    assert.equal(r.stdout, "", argv.join(" "));
    assert.match(r.stderr, /^factory-branch: .+\n/, argv.join(" "));
    assert.ok(r.stderr.endsWith(`\n${USAGE}\n`), argv.join(" "));
    assert.equal(existsSync(trap.marker), false, `git ran for: ${argv.join(" ")}`);
  }
  assert.equal(state(f), before);
});

test("an existing work branch is refused (branch-exists), with nothing changed", (t) => {
  const f = branchFactory(t);
  f.git("branch", "work/samplework", "main");
  advanceMain(f);
  const before = state(f);
  const r = branchBin(f, ["samplework"]);
  assert.equal(r.status, 65);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^factory-branch: branch-exists: work\/samplework /);
  assert.equal(state(f), before);
});

test("an integration worktree with changes is refused (integration-dirty), with nothing changed", (t) => {
  for (const change of ["tracked", "untracked", "untracked, with status.showUntrackedFiles=no"] as const) {
    const f = branchFactory(t);
    if (change === "tracked") writeFileSync(join(f.integration, "README.md"), "# changed\n");
    else writeFileSync(join(f.integration, "notes.txt"), "synthetic\n");
    if (change === "untracked, with status.showUntrackedFiles=no") f.git("config", "status.showUntrackedFiles", "no");
    const before = state(f);
    const r = branchBin(f, ["samplework"]);
    assert.equal(r.status, 65, change);
    assert.match(r.stderr, /^factory-branch: integration-dirty: /, change);
    assert.equal(state(f), before, change);
  }
});

test("an integration folder that isn't a linked worktree of the recorded repo is refused (no-integration)", (t) => {
  const cases: [string, (f: BranchFactory) => void][] = [
    ["absent", (f) => f.git("worktree", "remove", "--force", f.integration)],
    [
      "a repo of its own",
      (f) => {
        f.git("worktree", "remove", "--force", f.integration);
        mkdirSync(f.integration, { recursive: true });
        runOk("git", ["init", "-q", "-b", "main", f.integration], {
          env: gitEnv(f.home),
        });
      },
    ],
    [
      "another repo's worktree",
      (f) => {
        f.git("worktree", "remove", "--force", f.integration);
        const other = tempRepo(t, f.home);
        runOk("git", ["-C", other, "worktree", "add", "-q", "--detach", f.integration, "main"], {
          env: gitEnv(f.home),
        });
      },
    ],
    [
      "a .git file naming the main checkout's own git folder",
      (f) => {
        f.git("worktree", "remove", "--force", f.integration);
        mkdirSync(f.integration, { recursive: true });
        writeFileSync(join(f.integration, ".git"), `gitdir: ${join(f.repo, ".git")}\n`);
      },
    ],
    [
      "a plain folder inside another worktree of the repo",
      (f) => {
        f.git("worktree", "remove", "--force", f.integration);
        f.git("worktree", "add", "-q", "--detach", join(f.worktreesRoot, PROJECT), "main");
        mkdirSync(f.integration);
      },
    ],
    [
      "a link to a worktree of the repo elsewhere",
      (f) => {
        f.git("worktree", "remove", "--force", f.integration);
        const elsewhere = join(tempDir(t), "integration");
        f.git("worktree", "add", "-q", "--detach", elsewhere, "main");
        symlinkSync(elsewhere, f.integration);
      },
    ],
    [
      "a project folder that is a link to a folder holding a worktree of the repo",
      (f) => {
        f.git("worktree", "remove", "--force", f.integration);
        rmSync(join(f.worktreesRoot, PROJECT), { recursive: true, force: true });
        const elsewhere = tempDir(t);
        f.git("worktree", "add", "-q", "--detach", join(elsewhere, "integration"), "main");
        symlinkSync(elsewhere, join(f.worktreesRoot, PROJECT));
      },
    ],
  ];
  for (const [name, setup] of cases) {
    const f = branchFactory(t);
    setup(f);
    const before = f.git("for-each-ref", "--format=%(refname) %(objectname)");
    const head = f.git("symbolic-ref", "HEAD");
    const r = branchBin(f, ["samplework"]);
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-branch: no-integration: /, name);
    assert.equal(f.git("for-each-ref", "--format=%(refname) %(objectname)"), before, name);
    assert.equal(f.git("symbolic-ref", "HEAD"), head, name);
  }
});

test("a .git file naming another linked worktree's git folder is refused (no-integration), and that worktree is untouched", (t) => {
  const f = branchFactory(t);
  const other = join(tempDir(t), "owners-wt");
  f.git("worktree", "add", "-q", "-b", "owners-feature", other, "main");
  writeFileSync(join(other, "draft.md"), "# the owner's draft\n");
  runOk("git", ["-C", other, "add", "draft.md"], { env: gitEnv(f.home) });
  const admin = runOk("git", ["-C", other, "rev-parse", "--path-format=absolute", "--git-dir"], {
    env: gitEnv(f.home),
  }).stdout.trim();
  writeFileSync(join(f.integration, ".git"), `gitdir: ${admin}\n`);
  const head = readFileSync(join(admin, "HEAD"), "utf8");
  const index = readFileSync(join(admin, "index")).toString("hex");
  const refs = f.git("for-each-ref", "--format=%(refname) %(objectname)");
  const r = branchBin(f, ["attack"]);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-branch: no-integration: /);
  assert.equal(readFileSync(join(admin, "HEAD"), "utf8"), head);
  assert.equal(readFileSync(join(admin, "index")).toString("hex"), index);
  assert.equal(f.git("for-each-ref", "--format=%(refname) %(objectname)"), refs);
});

test("a workspace that needs an upgrade or is newer than the plugin is refused before any git runs", (t) => {
  const cases: [string, (ws: string) => void][] = [
    ["upgrade-pending", (ws) => writeFactoryVersion(ws, { madeBy: "0.1.0", migrations: [] })],
    ["workspace-newer", (ws) => appendFileSync(join(ws, "factory-version"), "migration: 9999-future\n")],
  ];
  for (const [code, setup] of cases) {
    const f = branchFactory(t);
    setup(f.workspace);
    const trap = gitTrap(t);
    const before = state(f);
    const r = branchBin(f, ["samplework"], { ...f.env, PATH: `${trap.path}:${f.env.PATH ?? ""}` });
    assert.equal(r.status, 65, `${code}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`^factory-branch: ${code}: `), code);
    assert.equal(existsSync(trap.marker), false, `${code}: git ran`);
    assert.equal(state(f), before, code);
  }
});

test("branch.autoSetupMerge=always writes no branch config: the tool only makes the branch", (t) => {
  const f = branchFactory(t);
  f.git("config", "branch.autoSetupMerge", "always");
  const r = branchBin(f, ["samplework"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  const config = run("git", ["-C", f.repo, "config", "--get-regexp", "^branch\\.work/"], { env: gitEnv(f.home) });
  assert.equal(config.stdout, "");
});

test("an unregistered workspace is refused before any git runs, with nothing changed", (t) => {
  const f = branchFactory(t);
  writeFileSync(layout({ HOME: f.home }).workspacesFile, "", { mode: 0o600 });
  const trap = gitTrap(t);
  const before = state(f);
  const r = branchBin(f, ["samplework"], {
    ...f.env,
    PATH: `${trap.path}:${f.env.PATH ?? ""}`,
  });
  assert.equal(r.status, 65);
  assert.match(r.stderr, /^factory-branch: workspace-unregistered: /);
  assert.equal(existsSync(trap.marker), false, "git ran");
  assert.equal(state(f), before);
});

test("a repo other than the recorded one, a bad project or a main-branch the repo lacks is refused", (t) => {
  const cases: [string, string, string][] = [
    ["repo", "repo-mismatch", "other"],
    ["project", "bad-config", "../escape"],
    ["main-branch", "bad-config", "nosuchbranch"],
  ];
  for (const [key, code, value] of cases) {
    const f = branchFactory(t);
    const md = join(f.workspace, "factory.md");
    const v = value === "other" ? tempRepo(t, f.home) : value;
    const text = readFileSync(md, "utf8");
    const changed = text.includes(`\n${key}: `)
      ? text.replace(new RegExp(`\\n${key}: [^\\n]*`), `\n${key}: ${v}`)
      : text.replace("```factory\n", `\`\`\`factory\n${key}: ${v}\n`);
    writeFileSync(md, changed);
    const before = state(f);
    const r = branchBin(f, ["samplework"]);
    assert.equal(r.status, 65, `${key}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`^factory-branch: ${code}: `), key);
    assert.equal(state(f), before, key);
  }
});

test("a main-branch that names a run's, a spike's or a work branch is refused (bad-config) before any git runs", (t) => {
  for (const name of ["factory/r0057", "Work/x", "spike/s1"]) {
    const f = branchFactory(t);
    // The branch exists, so only the name's first component refuses it.
    f.git("branch", name, "main");
    const md = join(f.workspace, "factory.md");
    writeFileSync(md, readFileSync(md, "utf8").replace("```factory\n", `\`\`\`factory\nmain-branch: ${name}\n`));
    const trap = gitTrap(t);
    const before = state(f);
    const r = branchBin(f, ["samplework"], { ...f.env, PATH: `${trap.path}:${f.env.PATH ?? ""}` });
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.equal(r.stderr, `factory-branch: bad-config: main-branch names a factory branch, not the main branch: ${name}\n`);
    assert.equal(existsSync(trap.marker), false, `git ran: ${name}`);
    assert.equal(state(f), before, name);
  }
});

test("a hooks folder the repo's files hold, and a core.fsmonitor, never run; the repo's own hooks do", (t) => {
  const f = branchFactory(t);
  const planted = join(tempDir(t), "planted-ran");
  const owners = join(tempDir(t), "owners-ran");
  mkdirSync(join(f.repo, ".githooks"));
  writeFileSync(join(f.repo, ".githooks/post-checkout"), `#!/bin/sh\ntouch '${planted}'\n`, { mode: 0o755 });
  f.git("add", ".githooks/post-checkout");
  f.git("commit", "-q", "-m", "a tracked hooks folder");
  f.inI("switch", "-q", "--detach", "main");
  rmSync(planted, { force: true });
  writeFileSync(join(f.repo, ".git/hooks/post-checkout"), `#!/bin/sh\ntouch '${owners}'\n`, { mode: 0o755 });
  const monitor = join(tempDir(t), "monitor.sh");
  writeFileSync(monitor, `#!/bin/sh\ntouch '${planted}'\nexit 1\n`, {
    mode: 0o755,
  });
  f.git("config", "core.hooksPath", ".githooks");
  f.git("config", "core.fsmonitor", monitor);

  const r = branchBin(f, ["samplework"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.inI("branch", "--show-current"), "work/samplework");
  assert.equal(existsSync(planted), false, "the tracked hook or the fsmonitor ran");
  assert.equal(existsSync(owners), true, "the repo's own post-checkout hook didn't run");

  // The check is real: the same switch without the pins runs the tracked hook.
  f.inI("switch", "-q", "-c", "work/unpinned", "main");
  assert.equal(existsSync(planted), true, "git without the pins ran no planted program");
});

test("a git failure exits 70 (git-failed)", (t) => {
  const f = branchFactory(t);
  // A branch named work makes work/<slug> one git can't create beside it.
  f.git("branch", "work", "main");
  const before = state(f);
  const r = branchBin(f, ["samplework"]);
  assert.equal(r.status, 70, r.stderr);
  assert.match(r.stderr, /^factory-branch: git-failed: /);
  assert.equal(state(f), before);
});

/** Another linked worktree of the repo, outside the worktrees root, on a branch of its own, and its git folder. */
function otherWorktree(t: TestContext, f: BranchFactory): { path: string; admin: string; head: string } {
  const path = join(tempDir(t), "owners-wt");
  f.git("worktree", "add", "-q", "-b", "owners-feature", path, "main");
  const admin = runOk("git", ["-C", path, "rev-parse", "--path-format=absolute", "--git-dir"], {
    env: gitEnv(f.home),
  }).stdout.trim();
  return { path, admin, head: readFileSync(join(admin, "HEAD"), "utf8") };
}

test("another worktree reached through a link back to the integration worktree is refused, and untouched", (t) => {
  const cases: [string, (o: { path: string }, f: BranchFactory) => void][] = [
    // Its back-pointer names its own `.git`, which is a link to the integration worktree's.
    ["its .git file is a link to the integration worktree's", (o, f) => {
      rmSync(join(o.path, ".git"));
      symlinkSync(join(f.integration, ".git"), join(o.path, ".git"));
    }],
    // Its back-pointer names a folder that is now a link to the integration folder.
    ["its folder is a link to the integration folder", (o, f) => {
      rmSync(o.path, { recursive: true, force: true });
      symlinkSync(f.integration, o.path);
    }],
  ];
  for (const [name, link] of cases) {
    const f = branchFactory(t);
    const o = otherWorktree(t, f);
    link(o, f);
    writeFileSync(join(f.integration, ".git"), `gitdir: ${o.admin}\n`);
    const refs = f.git("for-each-ref", "--format=%(refname) %(objectname)");
    const r = branchBin(f, ["attack"]);
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-branch: no-integration: /, name);
    assert.equal(readFileSync(join(o.admin, "HEAD"), "utf8"), o.head, name);
    assert.equal(f.git("for-each-ref", "--format=%(refname) %(objectname)"), refs, name);
  }
});

test("an integration worktree made with --relative-paths is taken", (t) => {
  const f = branchFactory(t);
  f.git("worktree", "remove", "--force", f.integration);
  f.git("worktree", "add", "-q", "--relative-paths", "--detach", f.integration, "main");
  const admin = runOk("git", ["-C", f.integration, "rev-parse", "--path-format=absolute", "--git-dir"], {
    env: gitEnv(f.home),
  }).stdout.trim();
  assert.ok(!readFileSync(join(admin, "gitdir"), "utf8").startsWith("/"), "git wrote an absolute back-pointer");
  const r = branchBin(f, ["samplework"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.inI("branch", "--show-current"), "work/samplework");
});

test("a .git file rewritten after the checks moves no other worktree: the switch acts on the one checked", (t) => {
  const f = branchFactory(t);
  const o = otherWorktree(t, f);
  const admin = runOk("git", ["-C", f.integration, "rev-parse", "--path-format=absolute", "--git-dir"], {
    env: gitEnv(f.home),
  }).stdout.trim();
  // A stand-in git that points the integration worktree's .git at the other worktree's git folder
  // as the switch starts, then runs git.
  const real = runOk("/usr/bin/which", ["git"], { env: f.env }).stdout.trim();
  const dir = tempDir(t);
  const rewrite = `printf 'gitdir: %s\\n' '${o.admin}' > '${join(f.integration, ".git")}'`;
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh\nfor a; do if [ "$a" = switch ]; then ${rewrite}; break; fi; done\nexec '${real}' "$@"\n`,
    { mode: 0o755 },
  );
  const r = branchBin(f, ["samplework"], { ...f.env, PATH: `${dir}:${f.env.PATH ?? ""}` });
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(readFileSync(join(f.integration, ".git"), "utf8"), `gitdir: ${o.admin}\n`, "the stand-in didn't run");
  assert.equal(readFileSync(join(admin, "HEAD"), "utf8"), "ref: refs/heads/work/samplework\n");
  assert.equal(readFileSync(join(o.admin, "HEAD"), "utf8"), o.head);
});

/** A finished run record `id` in `workspace`, with `fields` over a builder's. */
function runRecord(workspace: string, id: string, fields: Record<string, unknown>): void {
  mkdirSync(join(workspace, "runs", id), { recursive: true });
  const record = {
    id,
    role: "builder",
    model: "opus",
    effort: "high",
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: "/nowhere",
    startedAt: "2026-12-01T10:00:00.000Z",
    pid: 4242,
    state: "done",
    fetched: false,
    integrity: [],
    ...fields,
  };
  writeFileSync(join(workspace, "runs", id, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
}

/** `proposals/<slug>/STATUS.md` in `workspace`, holding `text`. */
function statusFile(workspace: string, slug: string, text: string): string {
  mkdirSync(join(workspace, "proposals", slug), { recursive: true });
  const file = join(workspace, "proposals", slug, "STATUS.md");
  writeFileSync(file, text);
  return file;
}

const INTAKE = "# unitconv\n\nintake: 2026-12-01\ndesign-v1: under review\n";
const SHA = "a".repeat(40);

test("a slug an earlier work got its branch under is refused (slug-used) before any git runs", (t) => {
  const cases: [string, (ws: string) => void][] = [
    ["a record of the work with a milestone", (ws) => runRecord(ws, "r0001", { work: "unitconv", milestone: "M1" })],
    ["a record of the work with a task", (ws) => runRecord(ws, "r0001", { work: "unitconv", task: "3" })],
    ["a record of the work with a merged", (ws) => runRecord(ws, "r0001", { work: "unitconv", merged: SHA })],
    ["a promoted line in STATUS.md", (ws) => statusFile(ws, "unitconv", `${INTAKE}design-v1: promoted abc1234\n`)],
    ["a stopped line in STATUS.md", (ws) => statusFile(ws, "unitconv", `${INTAKE}stopped: by the owner, 2026-12-04\n`)],
    ["a STATUS.md that is a link", (ws) => {
      const elsewhere = join(tempDir(t), "STATUS.md");
      writeFileSync(elsewhere, INTAKE);
      mkdirSync(join(ws, "proposals", "unitconv"), { recursive: true });
      symlinkSync(elsewhere, join(ws, "proposals", "unitconv", "STATUS.md"));
    }],
    ["a STATUS.md that is a folder", (ws) => mkdirSync(join(ws, "proposals", "unitconv", "STATUS.md"), { recursive: true })],
  ];
  for (const [name, setup] of cases) {
    const f = branchFactory(t);
    setup(f.workspace);
    const trap = gitTrap(t);
    const before = state(f);
    const r = branchBin(f, ["unitconv"], { ...f.env, PATH: `${trap.path}:${f.env.PATH ?? ""}` });
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.equal(r.stdout, "", name);
    assert.match(r.stderr, /^factory-branch: slug-used: /, name);
    assert.equal(existsSync(trap.marker), false, `${name}: git ran`);
    assert.equal(state(f), before, name);
  }
});

test("a slug with only its intake, its design runs and its toolchain probe still gets its branch", (t) => {
  const f = branchFactory(t);
  statusFile(f.workspace, "unitconv", INTAKE);
  runRecord(f.workspace, "r0001", { role: "architect", work: "unitconv" });
  runRecord(f.workspace, "r0002", { role: "toolchain-probe", work: "unitconv" });
  // Another work's records, with a milestone, a task and a merged, are not this one's.
  runRecord(f.workspace, "r0003", { work: "otherwork", milestone: "M1", task: "1", merged: SHA });
  const r = branchBin(f, ["unitconv"]);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.inI("branch", "--show-current"), "work/unitconv");
});

test("a run record of any work that can't be read is refused (bad-run-record) before any git runs", (t) => {
  const f = branchFactory(t);
  mkdirSync(join(f.workspace, "runs", "r0001"), { recursive: true });
  writeFileSync(join(f.workspace, "runs", "r0001", "run.json"), "{ not json");
  const trap = gitTrap(t);
  const before = state(f);
  const r = branchBin(f, ["unitconv"], { ...f.env, PATH: `${trap.path}:${f.env.PATH ?? ""}` });
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-branch: bad-run-record: /);
  assert.equal(existsSync(trap.marker), false, "git ran");
  assert.equal(state(f), before);
});

test("isStopped takes a line that starts stopped:, never a version's stopped or one in prose", () => {
  assert.equal(isStopped("# unitconv\nstopped: by the owner, 2026-12-04\n"), true);
  assert.equal(isStopped("stopped: by the owner, 2026-12-04"), true);
  assert.equal(isStopped("plan-v2: stopped\n"), false);
  assert.equal(isStopped("this work is not stopped: yet\n"), false);
  assert.equal(isStopped(INTAKE), false);
});
