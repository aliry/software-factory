import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { USAGE, parsePushArgs, push } from "../src/push/cli.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { writeFactoryVersion } from "../src/upgrade/state.ts";
import { runBin } from "./helpers/cli.ts";
import { factory } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv, listing, tempDir } from "./helpers/tmp.ts";

/** A GitHub URL for the remote, which a stand-in ssh serves from the bare repo (`githubRemote`). */
const GITHUB_URL = "git@github.com:sample-owner/sample-app.git";
/** What a stand-in gh is asked for the GitHub remote. */
const GH_ARGS = "repo view github.com/sample-owner/sample-app --json visibility\n";

/** A test factory whose main branch is one commit ahead of `origin`, a bare repo in a temp folder. */
interface PushFactory extends Factory {
  /** The bare repo `origin` names. */
  remote: string;
  /** `git -C <remote> …`, trimmed. */
  inRemote: (...args: string[]) => string;
  /** Writes the owner's profile with `lines` in its factory block. */
  profile: (lines: string[]) => void;
}

/**
 * The factory, its repo with `origin` set to a bare repo that holds main's first commit, a second
 * commit on main (a landing), `push.remote: origin` in `factory.md` (with `lines`), and the bare
 * repo's path on the profile's `push.private-remotes`.
 */
function pushFactory(t: TestContext, lines: string[] = ["push.remote: origin"]): PushFactory {
  const f = factory(t, {}, { lines });
  const remote = join(tempDir(t), "remote.git");
  runOk("git", ["init", "-q", "--bare", "-b", "main", remote], { env: gitEnv(f.home) });
  f.git("remote", "add", "origin", remote);
  f.git("push", "-q", "origin", "main");
  writeFileSync(join(f.repo, "landed.md"), "# a landed change\n");
  f.git("add", "landed.md");
  f.git("commit", "-q", "-m", "feat: a landed change");
  const inRemote = (...args: string[]): string =>
    runOk("git", ["-C", remote, ...args], { env: gitEnv(f.home) }).stdout.trim();
  const profile = (profileLines: string[]): void => {
    const file = layout({ HOME: f.home }).profileFile;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `# Profile\n\n\`\`\`factory\n${profileLines.join("\n")}\n\`\`\`\n`);
  };
  profile([`push.private-remotes: ${remote}`]);
  return { ...f, remote, inRemote, profile };
}

function pushBin(f: Factory, args: string[] = [], env: NodeJS.ProcessEnv = f.env, cwd = f.workspace) {
  return runBin("factory-push", args, { env, cwd });
}

/** A folder holding a `name` program that touches `marker` and runs `body`: on the PATH first, it shows whether it ran. */
function trap(t: TestContext, name: string, body = "exit 1"): { path: string; marker: string; args: string } {
  const dir = tempDir(t);
  const marker = join(dir, `${name}-ran`);
  const args = join(dir, `${name}-args`);
  writeFileSync(join(dir, name), `#!/bin/sh\ntouch '${marker}'\necho "$@" > '${args}'\n${body}\n`, { mode: 0o755 });
  return { path: dir, marker, args };
}

const onPath = (f: Factory, dir: string): NodeJS.ProcessEnv => ({ ...f.env, PATH: `${dir}:${f.env.PATH ?? ""}` });

/** The remote's URLs appear nowhere in what the tool printed. */
function assertNoUrl(r: { stdout: string; stderr: string }, ...urls: string[]): void {
  for (const url of urls) {
    assert.ok(!r.stdout.includes(url), `stdout names the URL ${url}`);
    assert.ok(!r.stderr.includes(url), `stderr names the URL ${url}`);
  }
}

/**
 * Makes the remote's URL `GITHUB_URL`, listed on the profile, and its transport a stand-in ssh
 * (`core.sshCommand`, `ssh.variant: simple`) that serves the bare repo whatever host it is given: a
 * push to `GITHUB_URL` lands there, with no network, and git still sees a GitHub URL. `hang` makes
 * the stand-in wait instead.
 */
function githubRemote(f: PushFactory, o: { hang?: boolean } = {}): void {
  const ssh = join(dirname(f.remote), "ssh-standin");
  const body = o.hang === true ? "exec sleep 60" : `exec git receive-pack '${f.remote}'`;
  writeFileSync(ssh, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  f.git("config", "remote.origin.url", GITHUB_URL);
  f.git("config", "core.sshCommand", ssh);
  f.git("config", "ssh.variant", "simple");
  f.profile([`push.private-remotes: ${GITHUB_URL}`]);
}

test("the main branch is pushed to push.remote, and the remote's main is then the main checkout's", (t) => {
  const f = pushFactory(t);
  const head = f.git("rev-parse", "main");
  const r = pushBin(f);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `main pushed to origin: ${head.slice(0, 7)}\n`);
  assert.equal(f.inRemote("rev-parse", "main"), head);
  assertNoUrl(r, f.remote);
  // Nothing else went: the remote holds only main.
  assert.equal(f.inRemote("for-each-ref", "--format=%(refname)"), "refs/heads/main");
});

test("--workspace names the workspace from another folder, and main-branch names the branch pushed", (t) => {
  const f = pushFactory(t, ["push.remote: origin", "main-branch: trunk"]);
  f.git("branch", "trunk", "main");
  f.git("switch", "-q", "trunk");
  const r = pushBin(f, ["--workspace", f.workspace], f.env, f.home);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `trunk pushed to origin: ${f.git("rev-parse", "trunk").slice(0, 7)}\n`);
  assert.equal(f.inRemote("rev-parse", "trunk"), f.git("rev-parse", "trunk"));
});

test("a main-branch that names a run's, a spike's or a work branch is bad-config, and nothing is pushed (security M1)", (t) => {
  for (const name of ["factory/r0057", "Spike/s1", "work/unitconv"]) {
    const f = pushFactory(t, ["push.remote: origin", `main-branch: ${name}`]);
    f.git("branch", name, "main");
    f.git("switch", "-q", name);
    const before = f.inRemote("for-each-ref", "--format=%(refname) %(objectname)");
    const r = pushBin(f);
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.equal(r.stderr, `factory-push: bad-config: main-branch names a factory branch, not the main branch: ${name}\n`, name);
    assert.equal(f.inRemote("for-each-ref", "--format=%(refname) %(objectname)"), before, `${name}: the remote changed`);
  }
});

test("parsePushArgs takes --workspace, and nothing else", () => {
  assert.deepEqual(parsePushArgs([], "/samples/cwd"), { workspace: "/samples/cwd" });
  assert.deepEqual(parsePushArgs(["--workspace", "w"], "/samples/cwd"), { workspace: "/samples/cwd/w" });
  const usage = (e: unknown): boolean => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64;
  for (const argv of USAGE_ERRORS) assert.throws(() => parsePushArgs(argv, "/samples/cwd"), usage, argv.join(" "));
});

/** What factory-push refuses (64) before anything else: any positional, any option but --workspace. */
const USAGE_ERRORS: readonly string[][] = [
  ["origin"],
  ["origin", "main"],
  ["main"],
  ["+main"],
  ["refs/heads/main:refs/heads/main"],
  [""],
  ["--force"],
  ["-f"],
  ["--force-with-lease"],
  ["--tags"],
  ["--mirror"],
  ["--all"],
  ["--delete", "main"],
  ["--no-verify"],
  ["-C", "/tmp"],
  ["-c", "core.hooksPath=/tmp"],
  ["--", "origin"],
  ["--end-of-options", "origin"],
  ["--workspace"],
  ["--workspace", ""],
  ["--workspace=/tmp", "origin"],
  ["--help"],
];

test("any argument but --workspace exits 64 with the usage, and runs no git", (t) => {
  const f = pushFactory(t);
  const git = trap(t, "git");
  const before = listing(f.remote);
  for (const argv of USAGE_ERRORS) {
    const r = pushBin(f, argv, onPath(f, git.path));
    assert.equal(r.status, 64, argv.join(" "));
    assert.equal(r.stdout, "", argv.join(" "));
    assert.match(r.stderr, /^factory-push: .+\n/, argv.join(" "));
    assert.ok(r.stderr.endsWith(`\n${USAGE}\n`), argv.join(" "));
    assert.equal(existsSync(git.marker), false, `git ran for: ${argv.join(" ")}`);
  }
  assert.deepEqual(listing(f.remote), before);
});

test("an empty or absent push.remote is refused (no-push-remote) before any git runs", (t) => {
  for (const lines of [[], ["push.remote: "]]) {
    const f = pushFactory(t, lines);
    const git = trap(t, "git");
    const before = listing(f.remote);
    const r = pushBin(f, [], onPath(f, git.path));
    assert.equal(r.status, 65, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^factory-push: no-push-remote: /);
    assert.equal(existsSync(git.marker), false, "git ran");
    assert.deepEqual(listing(f.remote), before);
  }
});

test("an unregistered workspace, or one with a migration pending, is refused, with the remote unchanged", (t) => {
  const f = pushFactory(t);
  const before = listing(f.remote);
  writeFactoryVersion(f.workspace, { madeBy: "0.1.0", migrations: [] });
  const pending = pushBin(f);
  assert.equal(pending.status, 65);
  assert.match(pending.stderr, /^factory-push: upgrade-pending: /);
  writeFileSync(layout({ HOME: f.home }).workspacesFile, "", { mode: 0o600 });
  const git = trap(t, "git");
  const unregistered = pushBin(f, [], onPath(f, git.path));
  assert.equal(unregistered.status, 65);
  assert.match(unregistered.stderr, /^factory-push: workspace-unregistered: /);
  assert.equal(existsSync(git.marker), false, "git ran");
  assert.deepEqual(listing(f.remote), before);
});

test("a push.remote that names no remote of the repo is refused (no-such-remote), naming the remote only", (t) => {
  const f = pushFactory(t, ["push.remote: upstream"]);
  const before = listing(f.remote);
  const r = pushBin(f);
  assert.equal(r.status, 65, r.stderr);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^factory-push: no-such-remote: .*upstream/);
  assert.deepEqual(listing(f.remote), before);
});

test("a remote whose URL isn't on the profile's push.private-remotes is refused (public-remote)", (t) => {
  const cases: [string, (f: PushFactory) => void][] = [
    ["no profile", (f) => writeFileSync(layout({ HOME: f.home }).profileFile, "# Profile\n")],
    ["no list", (f) => f.profile(["autonomy: autonomous"])],
    ["another URL listed", (f) => f.profile([`push.private-remotes: ${f.remote}-other, /samples/other.git`])],
    // Each URL a push goes to must be listed: a second url, or a pushurl, that isn't is refused.
    ["a second url not listed", (f) => f.git("config", "--add", "remote.origin.url", join(dirname(f.remote), "x.git"))],
    ["a pushurl not listed", (f) => f.git("config", "remote.origin.pushurl", join(dirname(f.remote), "x.git"))],
  ];
  for (const [name, change] of cases) {
    const f = pushFactory(t);
    change(f);
    const before = listing(f.remote);
    const r = pushBin(f);
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.equal(r.stdout, "", name);
    assert.match(r.stderr, /^factory-push: public-remote: .*origin/, name);
    assertNoUrl(r, f.remote, join(dirname(f.remote), "x.git"));
    assert.deepEqual(listing(f.remote), before, name);
  }
});

test("a listed URL among others on the list is pushed to", (t) => {
  const f = pushFactory(t);
  f.profile([`push.private-remotes: /samples/other.git, ${f.remote} ,git@example.invalid:o/n.git`]);
  const r = pushBin(f);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.inRemote("rev-parse", "main"), f.git("rev-parse", "main"));
});

test("push.private-remotes counts only from the owner's profile: from factory.md or a stage line, bad-config", (t) => {
  const cases: [string, (f: PushFactory) => void, RegExp][] = [
    [
      "factory.md",
      (f) => {
        f.profile([]);
        const md = join(f.workspace, "factory.md");
        const text = readFileSync(md, "utf8").replace("```factory\n", `\`\`\`factory\npush.private-remotes: ${f.remote}\n`);
        writeFileSync(md, text);
      },
      /\(project\)/,
    ],
    [
      "a stage line of the profile's",
      (f) => f.profile([`stages.building.push.private-remotes: ${f.remote}`]),
      /\(stage:building@profile\)/,
    ],
  ];
  for (const [name, change, source] of cases) {
    const f = pushFactory(t, ["push.remote: origin", "stage: building"]);
    change(f);
    const before = listing(f.remote);
    const r = pushBin(f);
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-push: bad-config: remotes-outside-profile: push\.private-remotes \(/, name);
    assert.match(r.stderr, source, name);
    assertNoUrl(r, f.remote);
    assert.deepEqual(listing(f.remote), before, name);
  }
});

test("with gh on the PATH, a GitHub remote is pushed to only while gh says PRIVATE", (t) => {
  const f = pushFactory(t);
  githubRemote(f);
  const gh = trap(t, "gh", `echo '{"visibility":"PRIVATE"}'`);
  const r = pushBin(f, [], onPath(f, gh.path));
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.inRemote("rev-parse", "main"), f.git("rev-parse", "main"));
  assert.equal(readFileSync(gh.args, "utf8"), GH_ARGS);
  assertNoUrl(r, GITHUB_URL, f.remote);
});

test("a GitHub remote gh says is PUBLIC or INTERNAL is refused (public-remote), with the remote unchanged", (t) => {
  for (const visibility of ["PUBLIC", "INTERNAL"]) {
    const f = pushFactory(t);
    githubRemote(f);
    const gh = trap(t, "gh", `echo '{"visibility":"${visibility}"}'`);
    const before = listing(f.remote);
    const r = pushBin(f, [], onPath(f, gh.path));
    assert.equal(r.status, 65, `${visibility}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^factory-push: public-remote: .*origin/, visibility);
    assertNoUrl(r, GITHUB_URL, f.remote);
    assert.deepEqual(listing(f.remote), before, visibility);
  }
});

test("a gh that fails, or says something else, is refused (visibility-unknown), with the remote unchanged", (t) => {
  for (const body of ["echo 'gh: not logged in' >&2; exit 1", "echo 'not json'", `echo '{"visibility":""}'`, "exit 0"]) {
    const f = pushFactory(t);
    githubRemote(f);
    const gh = trap(t, "gh", body);
    const before = listing(f.remote);
    const r = pushBin(f, [], onPath(f, gh.path));
    assert.equal(r.status, 65, `${body}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^factory-push: visibility-unknown: .*origin/, body);
    assert.ok(!r.stderr.includes("not logged in"), body);
    assertNoUrl(r, GITHUB_URL, f.remote);
    assert.deepEqual(listing(f.remote), before, body);
  }
});

test("each GitHub URL form is read as its owner and name, and a remote off GitHub never runs gh", (t) => {
  // gh says PUBLIC, so each is refused before any push, and what gh was asked shows how it was read.
  for (const url of [
    "git@github.com:sample-owner/sample-app.git",
    "ssh://git@github.com/sample-owner/sample-app",
    "https://GitHub.com/sample-owner/sample-app/",
    "ssh://git@ssh.github.com:443/sample-owner/sample-app.git",
  ]) {
    const f = pushFactory(t);
    f.git("config", "remote.origin.url", url);
    f.profile([`push.private-remotes: ${url}`]);
    const gh = trap(t, "gh", `echo '{"visibility":"PUBLIC"}'`);
    const before = listing(f.remote);
    const r = pushBin(f, [], onPath(f, gh.path));
    assert.equal(r.status, 65, `${url}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-push: public-remote: /, url);
    assert.equal(readFileSync(gh.args, "utf8"), GH_ARGS, url);
    assertNoUrl(r, url);
    assert.deepEqual(listing(f.remote), before, url);
  }
  // A GitHub URL whose owner and name can't be read can't be checked.
  const odd = pushFactory(t);
  odd.git("config", "remote.origin.url", "https://github.com/sample-owner");
  odd.profile(["push.private-remotes: https://github.com/sample-owner"]);
  const oddGh = trap(t, "gh", `echo '{"visibility":"PRIVATE"}'`);
  const refused = pushBin(odd, [], onPath(odd, oddGh.path));
  assert.equal(refused.status, 65, refused.stderr);
  assert.match(refused.stderr, /^factory-push: visibility-unknown: /);
  assert.equal(existsSync(oddGh.marker), false, "gh ran for a URL with no owner and name");

  const f = pushFactory(t);
  const gh = trap(t, "gh", "exit 1");
  const r = pushBin(f, [], onPath(f, gh.path));
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(existsSync(gh.marker), false, "gh ran for a remote off GitHub");
});

test("with no gh on the PATH, the profile's list alone decides for a GitHub remote", (t) => {
  const f = pushFactory(t);
  githubRemote(f);
  // A PATH of node and git alone, and the system's folders, which hold no gh.
  const bin = tempDir(t);
  for (const tool of ["node", "git"]) {
    const found = runOk("/usr/bin/which", [tool], { env: f.env }).stdout.trim();
    symlinkSync(found, join(bin, tool));
  }
  for (const dir of ["/usr/bin", "/bin"]) assert.equal(existsSync(join(dir, "gh")), false, `${dir}/gh exists`);
  const env = { ...f.env, PATH: `${bin}:/usr/bin:/bin` };
  const r = pushBin(f, [], env);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.inRemote("rev-parse", "main"), f.git("rev-parse", "main"));

  // Off the list, it is still refused.
  f.profile(["push.private-remotes: https://github.com/sample-owner/other.git"]);
  const refused = pushBin(f, [], env);
  assert.equal(refused.status, 65, refused.stderr);
  assert.match(refused.stderr, /^factory-push: public-remote: /);
});

/** A `running` record of run `id`, whose runner is this test process. */
function liveRecord(workspace: string, id: string): void {
  mkdirSync(join(workspace, "runs", id), { recursive: true });
  const record = {
    id,
    role: "builder",
    model: "opus",
    effort: "high",
    base: "0".repeat(40),
    branch: `factory/${id}`,
    clone: "/nowhere",
    startedAt: new Date().toISOString(),
    pid: process.pid,
    state: "running",
    fetched: false,
    integrity: [],
  };
  writeFileSync(join(workspace, "runs", id, "run.json"), `${JSON.stringify(record, null, 2)}\n`);
}

test("a run that may be live is refused (run-live), with the remote unchanged", (t) => {
  const f = pushFactory(t);
  liveRecord(f.workspace, "r0001");
  const before = listing(f.remote);
  const r = pushBin(f);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-push: run-live: run r0001's runner, pid \d+, is alive: /);
  assert.deepEqual(listing(f.remote), before);
});

test("a held runs/.lock is waited for, then refused (lock-busy), with the remote unchanged", (t) => {
  const f = pushFactory(t);
  mkdirSync(join(f.workspace, "runs"));
  writeFileSync(join(f.workspace, "runs/.lock"), `${process.pid}\n`);
  const before = listing(f.remote);
  const busy = (e: unknown): boolean => e instanceof FactoryError && e.code === "lock-busy" && e.exitCode === 75;
  assert.throws(() => push({ workspace: f.workspace }, f.env, { lockWaitMs: 100 }), busy);
  assert.deepEqual(listing(f.remote), before);
});

test("a main checkout off the main branch, or with anything uncommitted, is refused, with the remote unchanged", (t) => {
  const cases: [string, string, (f: PushFactory) => void][] = [
    ["not-on-main", "another branch", (f) => f.git("switch", "-q", "-c", "owner-topic")],
    ["not-on-main", "detached", (f) => f.git("switch", "-q", "--detach", "main")],
    ["checkout-dirty", "an untracked file", (f) => writeFileSync(join(f.repo, "owner-notes.txt"), "synthetic\n")],
    ["checkout-dirty", "a tracked file changed", (f) => writeFileSync(join(f.repo, "README.md"), "# edit\n")],
    [
      "checkout-dirty",
      "an untracked file the config hides",
      (f) => {
        f.git("config", "status.showUntrackedFiles", "no");
        writeFileSync(join(f.repo, "owner-notes.txt"), "synthetic\n");
      },
    ],
  ];
  for (const [code, name, change] of cases) {
    const f = pushFactory(t);
    change(f);
    const before = listing(f.remote);
    const r = pushBin(f);
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`^factory-push: ${code}: `), name);
    assert.deepEqual(listing(f.remote), before, name);
  }
});

test("a remote main that diverged is refused (push-rejected), with the remote unchanged", (t) => {
  for (const fetched of [false, true]) {
    const f = pushFactory(t);
    // Someone else pushed to the remote's main.
    const other = join(tempDir(t), "other");
    runOk("git", ["clone", "-q", f.remote, other], { env: gitEnv(f.home) });
    writeFileSync(join(other, "theirs.md"), "# theirs\n");
    runOk("git", ["-C", other, "add", "theirs.md"], { env: gitEnv(f.home) });
    runOk("git", ["-C", other, "commit", "-q", "-m", "theirs"], { env: gitEnv(f.home) });
    runOk("git", ["-C", other, "push", "-q", "origin", "main"], { env: gitEnv(f.home) });
    // With their commit fetched, git says non-fast-forward; without, fetch first.
    if (fetched) f.git("fetch", "-q", "origin");
    const before = listing(f.remote);
    const r = pushBin(f);
    assert.equal(r.status, 65, `fetched ${fetched}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^factory-push: push-rejected: .*origin/);
    assertNoUrl(r, f.remote);
    assert.deepEqual(listing(f.remote), before);
  }
});

test("a transport failure exits 70 (git-failed), naming the remote and never its URL", (t) => {
  const f = pushFactory(t);
  const gone = join(dirname(f.remote), "gone.git");
  f.git("config", "remote.origin.url", gone);
  f.profile([`push.private-remotes: ${gone}`]);
  const r = pushBin(f);
  assert.equal(r.status, 70, r.stderr);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^factory-push: git-failed: .*origin/);
  assertNoUrl(r, gone);
});

test("no tag, no other branch and no mirror goes, whatever the repo's config says", (t) => {
  const f = pushFactory(t);
  f.git("tag", "-a", "-m", "a release", "v1.0.0", "main");
  f.git("branch", "owner-topic", "main");
  f.git("config", "push.followTags", "true");
  f.git("config", "remote.origin.push", "refs/heads/*:refs/heads/*");
  // Redirects to a second remote send nothing there: the push names push.remote's remote itself.
  const second = join(tempDir(t), "second.git");
  runOk("git", ["init", "-q", "--bare", "-b", "main", second], { env: gitEnv(f.home) });
  f.git("remote", "add", "second", second);
  f.git("config", "branch.main.pushRemote", "second");
  f.git("config", "remote.pushDefault", "second");
  const r = pushBin(f);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.inRemote("for-each-ref", "--format=%(refname)"), "refs/heads/main");
  const inSecond = runOk("git", ["-C", second, "for-each-ref"], { env: gitEnv(f.home) }).stdout;
  assert.equal(inSecond, "", "a ref went to the second remote");

  // A mirror remote would force every ref: git refuses it with the one refspec, and nothing goes.
  const m = pushFactory(t);
  m.git("config", "remote.origin.mirror", "true");
  const before = listing(m.remote);
  const mirrored = pushBin(m);
  assert.equal(mirrored.status, 70, mirrored.stderr);
  assert.match(mirrored.stderr, /^factory-push: git-failed: /);
  assert.deepEqual(listing(m.remote), before);
});

test("a hooks folder the repo's files hold never runs at the push; the repo's own pre-push hook does", (t) => {
  const f = pushFactory(t);
  const planted = join(tempDir(t), "planted-ran");
  const owners = join(tempDir(t), "owners-ran");
  mkdirSync(join(f.repo, ".githooks"));
  writeFileSync(join(f.repo, ".githooks/pre-push"), `#!/bin/sh\ntouch '${planted}'\n`, { mode: 0o755 });
  f.git("add", ".githooks/pre-push");
  f.git("commit", "-q", "-m", "a tracked hooks folder");
  writeFileSync(join(f.repo, ".git/hooks/pre-push"), `#!/bin/sh\ntouch '${owners}'\n`, { mode: 0o755 });
  f.git("config", "core.hooksPath", ".githooks");

  const r = pushBin(f);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(f.inRemote("rev-parse", "main"), f.git("rev-parse", "main"));
  assert.equal(existsSync(planted), false, "the tracked pre-push hook ran");
  assert.equal(existsSync(owners), true, "the repo's own pre-push hook didn't run");

  // The check is real: a push without the pin runs the tracked hook.
  f.git("commit", "-q", "--allow-empty", "-m", "another");
  f.git("push", "-q", "origin", "main");
  assert.equal(existsSync(planted), true, "git without the pin ran no planted hook");
});

test("a rewrite rule that sends the remote's listed URL elsewhere is refused (public-remote), and nothing goes", (t) => {
  for (const key of ["insteadOf", "pushInsteadOf"]) {
    const f = pushFactory(t);
    const elsewhere = join(tempDir(t), "elsewhere.git");
    runOk("git", ["init", "-q", "--bare", "-b", "main", elsewhere], { env: gitEnv(f.home) });
    // The configured url is the listed one; git would push to `elsewhere`.
    f.git("config", `url.${elsewhere}.${key}`, f.remote);
    const before = listing(f.remote);
    const r = pushBin(f);
    assert.equal(r.status, 65, `${key}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-push: public-remote: .*origin/, key);
    assertNoUrl(r, f.remote, elsewhere);
    assert.deepEqual(listing(f.remote), before, key);
    assert.equal(runOk("git", ["-C", elsewhere, "for-each-ref"], { env: gitEnv(f.home) }).stdout, "", key);
  }
});

test("a remote URL that carries a credential is refused (remote-credentials), never shown", (t) => {
  for (const url of ["https://sample-user:sample-token@example.invalid/o/n.git", "https://sample-token@github.com/o/n.git"]) {
    const f = pushFactory(t);
    f.git("config", "remote.origin.url", url);
    const before = listing(f.remote);
    const r = pushBin(f);
    assert.equal(r.status, 65, `${url}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-push: remote-credentials: .*origin/, url);
    assert.ok(!(r.stdout + r.stderr).includes("sample-token"), url);
    assert.deepEqual(listing(f.remote), before, url);
  }
});

test("a push goes only while gates.merge is the coordinator's: below autonomous, gate-owner", (t) => {
  const cases: [string, string[]][] = [
    ["all-decisions", ["autonomy: all-decisions"]],
    ["major-decisions", ["autonomy: major-decisions"]],
    ["gates.merge: owner at autonomous", ["autonomy: autonomous", "gates.merge: owner"]],
  ];
  for (const [name, lines] of cases) {
    const f = pushFactory(t, ["push.remote: origin", ...lines]);
    const trapped = trap(t, "git");
    const before = listing(f.remote);
    const r = pushBin(f, [], onPath(f, trapped.path));
    assert.equal(r.status, 65, `${name}: ${r.stderr}`);
    assert.match(r.stderr, /^factory-push: gate-owner: gates\.merge is owner /, name);
    assert.equal(existsSync(trapped.marker), false, `${name}: git ran`);
    assert.deepEqual(listing(f.remote), before, name);
  }
  const f = pushFactory(t, ["push.remote: origin", "autonomy: autonomous"]);
  const r = pushBin(f);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.inRemote("rev-parse", "main"), f.git("rev-parse", "main"));
});

test("a legacy remotes file is no remote of the repo's config (no-such-remote)", (t) => {
  const f = pushFactory(t, ["push.remote: legacy"]);
  mkdirSync(join(f.repo, ".git/remotes"), { recursive: true });
  writeFileSync(join(f.repo, ".git/remotes/legacy"), `URL: ${f.remote}\nPush: refs/heads/main:refs/heads/main\n`);
  f.profile([`push.private-remotes: ${f.remote}`]);
  const before = listing(f.remote);
  const r = pushBin(f);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /^factory-push: no-such-remote: .*legacy/);
  assertNoUrl(r, f.remote);
  assert.deepEqual(listing(f.remote), before);
});

test("a gh that hangs is refused (visibility-unknown) at its time limit, with the remote unchanged", (t) => {
  const f = pushFactory(t);
  githubRemote(f);
  const gh = trap(t, "gh", "exec sleep 60");
  const before = listing(f.remote);
  const started = Date.now();
  const unknown = (e: unknown): boolean =>
    e instanceof FactoryError && e.code === "visibility-unknown" && e.exitCode === 65 && !e.message.includes(GITHUB_URL);
  assert.throws(() => push({ workspace: f.workspace }, onPath(f, gh.path), { ghTimeoutMs: 500 }), unknown);
  assert.ok(Date.now() - started < 10_000, "the refusal waited past the time limit");
  assert.deepEqual(listing(f.remote), before);
});

test("a push that hangs is stopped (push-timeout, 70) at its time limit, with the remote unchanged", (t) => {
  const f = pushFactory(t);
  githubRemote(f, { hang: true });
  const gh = trap(t, "gh", `echo '{"visibility":"PRIVATE"}'`);
  const before = listing(f.remote);
  const started = Date.now();
  const timeout = (e: unknown): boolean =>
    e instanceof FactoryError && e.code === "push-timeout" && e.exitCode === 70 && !e.message.includes(GITHUB_URL);
  assert.throws(() => push({ workspace: f.workspace }, onPath(f, gh.path), { pushTimeoutMs: 500 }), timeout);
  assert.ok(Date.now() - started < 10_000, "the push ran past its time limit");
  assert.deepEqual(listing(f.remote), before);
});
