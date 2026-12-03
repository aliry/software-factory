import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { USAGE, deploy, localDeployBlock, parseDeployArgs } from "../src/deploy/cli.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { canonicalLoose, layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { writeFactoryVersion } from "../src/upgrade/state.ts";
import { runBin } from "./helpers/cli.ts";
import { PROJECT, factory } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";
import { gitEnv, tempDir } from "./helpers/tmp.ts";

/*
 * Every command these tests deploy is harmless: `echo`, `touch`, `pwd`, `env` and `sleep`, each
 * writing only into a temp folder of the test's.
 */

/** The block's exact text, as the owner approves it: each line between the fences, with its `\n`. */
const blockText = (lines: string[]): string => lines.map((l) => `${l}\n`).join("");
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A repo `CLAUDE.md` with `lines` as its `## Local deploy` block, between other sections. */
function claudeMd(lines: string[]): string {
  return [
    "# Conventions",
    "",
    "Build with `make`, test with `make test`.",
    "",
    "## Local deploy",
    "",
    "These run on this Mac only. A server starts itself detached.",
    "",
    "```sh",
    ...lines,
    "```",
    "",
    "## Layout",
    "",
    "- `src/`: the code",
    "",
  ].join("\n");
}

interface DeployFactory extends Factory {
  /** A temp folder the deploy's lines write into. */
  out: string;
  /** Writes the owner's profile with `lines` in its factory block. */
  profile: (lines: string[]) => void;
  /** Commits `text` as the repo's `CLAUDE.md` on the current branch. */
  commitClaudeMd: (text: string) => void;
  /** The approval line for `lines`' block in this workspace's recorded repo. */
  approval: (lines: string[]) => string;
}

/**
 * A factory at `autonomous` whose main branch's `CLAUDE.md` holds `block(out)` under `## Local
 * deploy`, approved for its repo in the owner's profile (unless `approve` is false).
 */
function deployFactory(
  t: TestContext,
  block: (out: string) => string[],
  o: { lines?: string[]; approve?: boolean } = {},
): DeployFactory {
  const f = factory(t, {}, { lines: o.lines ?? [] });
  const out = tempDir(t);
  const profile = (profileLines: string[]): void => {
    const file = layout({ HOME: f.home }).profileFile;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `# Profile\n\n\`\`\`factory\n${profileLines.join("\n")}\n\`\`\`\n`);
  };
  const commitClaudeMd = (text: string): void => {
    writeFileSync(join(f.repo, "CLAUDE.md"), text);
    f.git("add", "CLAUDE.md");
    f.git("commit", "-q", "-m", "docs: the conventions");
  };
  const approval = (lines: string[]): string => `${canonicalLoose(f.repo)}:${sha256(blockText(lines))}`;
  const lines = block(out);
  commitClaudeMd(claudeMd(lines));
  if (o.approve !== false) profile([`deploy.local.approved: ${approval(lines)}`]);
  return { ...f, out, profile, commitClaudeMd, approval };
}

function deployBin(f: Factory, args: string[] = [], env: NodeJS.ProcessEnv = f.env, cwd = f.workspace) {
  return runBin("factory-deploy", args, { env, cwd });
}

/** The deploy logs in the workspace's `runs/`, by name. */
function logs(f: Factory): string[] {
  const runs = join(f.workspace, "runs");
  return existsSync(runs) ? readdirSync(runs).filter((n) => n.startsWith("deploy-")) : [];
}

/** The block of the usual test: two lines that record their order, and one that records its folder. */
const twoLines = (out: string): string[] => [
  `echo first >> '${out}/order'`,
  `pwd > '${out}/cwd'`,
  `echo second >> '${out}/order'`,
];

test("an approved block runs each line in the main checkout, in order, and logs its output to runs/", (t) => {
  const f = deployFactory(t, (out) => [...twoLines(out), "echo the deploy-own output"]);
  const head = f.git("rev-parse", "main");
  const r = deployBin(f);
  assert.equal(r.stderr, "");
  assert.equal(r.status, 0);
  assert.equal(readFileSync(join(f.out, "order"), "utf8"), "first\nsecond\n");
  assert.equal(readFileSync(join(f.out, "cwd"), "utf8"), `${f.repo}\n`);
  const [log, ...more] = logs(f);
  assert.deepEqual(more, []);
  assert.match(log ?? "", /^deploy-\d{8}-\d{4}\.log$/);
  // The output goes to the log, never to what the tool prints.
  assert.match(readFileSync(join(f.workspace, "runs", log ?? ""), "utf8"), /the deploy-own output/);
  assert.ok(!r.stdout.includes("the deploy-own output"), r.stdout);
  // What it prints is line numbers, exits and durations, then one summary line.
  const printed = r.stdout.split("\n");
  for (const n of [1, 2, 3, 4]) assert.match(printed[n - 1] ?? "", new RegExp(`^line ${n}: exit 0, \\d+\\.\\d s$`));
  const summary = `deployed main at ${head.slice(0, 7)}: 4 line(s), output in runs/${log ?? ""}`;
  assert.equal(printed[4], summary);
  assert.equal(printed.length, 6);
});

test("blank lines and # comments in the block are skipped, and lines are numbered as the block shows them", (t) => {
  const f = deployFactory(t, (out) => ["# the first step", `touch '${out}/a'`, "", `touch '${out}/b'`]);
  const r = deployBin(f);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^line 2: exit 0, [\d.]+ s\nline 4: exit 0, [\d.]+ s\ndeployed main at \w{7}: 2 line\(s\), /);
  assert.ok(existsSync(join(f.out, "a")) && existsSync(join(f.out, "b")));
});

test("--workspace names the workspace from another folder, and main-branch names the branch read", (t) => {
  const f = deployFactory(t, twoLines, { lines: ["main-branch: trunk"] });
  f.git("branch", "trunk", "main");
  f.git("switch", "-q", "trunk");
  const r = deployBin(f, ["--workspace", f.workspace], f.env, f.home);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\ndeployed trunk at \w{7}: 3 line\(s\), /);
  assert.equal(readFileSync(join(f.out, "order"), "utf8"), "first\nsecond\n");
});

test("a main-branch that names a run's, a spike's or a work branch is bad-config, and runs nothing (security M1)", (t) => {
  for (const name of ["factory/r0057", "Spike/s1", "work/unitconv"]) {
    const f = deployFactory(t, twoLines, { lines: [`main-branch: ${name}`] });
    f.git("branch", name, "main");
    f.git("switch", "-q", name);
    const r = deployBin(f);
    refusedUnrun(f, r, "bad-config", name);
    assert.equal(r.stderr, `factory-deploy: bad-config: main-branch names a factory branch, not the main branch: ${name}\n`, name);
  }
});

test("parseDeployArgs takes --workspace, and nothing else", () => {
  assert.deepEqual(parseDeployArgs([], "/samples/cwd"), { workspace: "/samples/cwd" });
  assert.deepEqual(parseDeployArgs(["--workspace", "w"], "/samples/cwd"), { workspace: "/samples/cwd/w" });
  const usage = (e: unknown): boolean => e instanceof FactoryError && e.code === "usage" && e.exitCode === 64;
  for (const argv of USAGE_ERRORS) assert.throws(() => parseDeployArgs(argv, "/samples/cwd"), usage, argv.join(" "));
});

/** What factory-deploy refuses (64) before anything else: any positional, any option but --workspace. */
const USAGE_ERRORS: readonly string[][] = [
  ["echo hi"],
  ["--", "echo", "hi"],
  ["--command", "echo hi"],
  ["-c", "echo hi"],
  ["--block", "x"],
  ["--force"],
  ["--yes"],
  [""],
  ["--workspace"],
  ["--workspace", ""],
  ["--workspace=/tmp", "touch"],
  ["--help"],
];

test("any argument but --workspace exits 64 with the usage, and runs nothing", (t) => {
  const f = deployFactory(t, twoLines);
  for (const argv of USAGE_ERRORS) {
    const r = deployBin(f, argv);
    assert.equal(r.status, 64, argv.join(" "));
    assert.equal(r.stdout, "", argv.join(" "));
    assert.ok(r.stderr.startsWith("factory-deploy: ") && r.stderr.endsWith(`\n${USAGE}\n`), argv.join(" "));
  }
  assert.equal(existsSync(join(f.out, "order")), false, "a line ran");
  assert.deepEqual(logs(f), []);
});

/** Asserts that `r` refused with `code` (65) and that nothing of the block ran, nor any log was made. */
function refusedUnrun(f: DeployFactory, r: { status: number | null; stderr: string }, code: string, name = ""): void {
  assert.equal(r.status, 65, `${name}: ${r.stderr}`);
  assert.match(r.stderr, new RegExp(`^factory-deploy: ${code}: `), name);
  assert.deepEqual(readdirSync(f.out), [], `${name}: a line ran`);
  assert.deepEqual(logs(f), [], `${name}: a log was made`);
}

test("a changed block is deploy-unapproved, runs nothing, and prints the block and the approval it needs", (t) => {
  const f = deployFactory(t, twoLines);
  const changed = [...twoLines(f.out), `touch '${f.out}/added'`];
  f.commitClaudeMd(claudeMd(changed));
  const r = deployBin(f);
  refusedUnrun(f, r, "deploy-unapproved");
  assert.ok(r.stderr.includes(`\`\`\`sh\n${blockText(changed)}\`\`\`\n`), r.stderr);
  assert.ok(r.stderr.includes(f.approval(changed)), "the refusal doesn't name the approval it needs");
});

test("no approval at all, or one for another repo's identical block, is deploy-unapproved", (t) => {
  const f = deployFactory(t, twoLines, { approve: false });
  refusedUnrun(f, deployBin(f), "deploy-unapproved", "no profile");
  const lines = twoLines(f.out);
  f.profile([`deploy.local.approved: /other/repo:${sha256(blockText(lines))}`]);
  refusedUnrun(f, deployBin(f), "deploy-unapproved", "another repo's");
  // An approval of the block's hash with something more or less around it is none either.
  f.profile([`deploy.local.approved: ${canonicalLoose(f.repo)}:${sha256(blockText(lines).trimEnd())}`]);
  refusedUnrun(f, deployBin(f), "deploy-unapproved", "the text without its last newline");
  // Among other repos' approvals, this repo's still counts.
  f.profile([`deploy.local.approved: /other/repo:${"0".repeat(64)}, ${f.approval(lines)}`]);
  const r = deployBin(f);
  assert.equal(r.status, 0, r.stderr);
});

test("factory.md naming another project doesn't borrow that project's approval: an approval is of the recorded repo (ruling S20)", (t) => {
  // The owner approved the block for another repo, `/other/repo`, whose project is `other-project`.
  const f = deployFactory(t, twoLines, { approve: false });
  const lines = twoLines(f.out);
  f.profile([`deploy.local.approved: /other/repo:${sha256(blockText(lines))}`]);
  // A steered coordinator renames its project, a line of factory.md it can edit, to that one's.
  const md = join(f.workspace, "factory.md");
  writeFileSync(md, readFileSync(md, "utf8").replace(`project: ${PROJECT}`, "project: other-project"));
  const r = deployBin(f);
  refusedUnrun(f, r, "deploy-unapproved", "the renamed project");
  assert.ok(r.stderr.includes(f.approval(lines)), "the refusal names the approval this repo needs");
  // The old form, a project's name, is no approval at all: the entry itself is refused.
  f.profile([`deploy.local.approved: other-project:${sha256(blockText(lines))}`]);
  refusedUnrun(f, deployBin(f), "bad-config", "a project's name");
  // The recorded repo's own approval runs whatever project factory.md names.
  f.profile([`deploy.local.approved: ${f.approval(lines)}`]);
  assert.equal(deployBin(f).status, 0);
});

test("only the main branch's committed block runs: never the work tree's, another branch's or a replacement's", (t) => {
  const f = deployFactory(t, twoLines);
  const lines = twoLines(f.out);
  const extra = [...lines, `touch '${f.out}/not-committed'`];
  // The working tree's CLAUDE.md differs while git status says nothing changed.
  f.git("update-index", "--assume-unchanged", "CLAUDE.md");
  writeFileSync(join(f.repo, "CLAUDE.md"), claudeMd(extra));
  assert.equal(f.git("status", "--porcelain"), "");
  // Another branch holds a block, approved too.
  f.git("branch", "work/other", "main");
  const other = [`touch '${f.out}/other-branch'`];
  f.profile([`deploy.local.approved: ${f.approval(lines)},${f.approval(extra)},${f.approval(other)}`]);
  const r = deployBin(f);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(join(f.out, "not-committed")), false, "the working tree's line ran");
  assert.equal(readFileSync(join(f.out, "order"), "utf8"), "first\nsecond\n");

  // A replace ref that swaps the committed CLAUDE.md's blob for another is never followed.
  const swapped = runOk("git", ["-C", f.repo, "hash-object", "-w", "--stdin"], {
    env: gitEnv(f.home),
    input: claudeMd(extra),
  }).stdout.trim();
  f.git("replace", f.git("rev-parse", "main:CLAUDE.md"), swapped);
  assert.match(f.git("cat-file", "blob", "main:CLAUDE.md"), /not-committed/);
  const replaced = deployBin(f);
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.equal(existsSync(join(f.out, "not-committed")), false, "the replacement's line ran");
  assert.equal(existsSync(join(f.out, "other-branch")), false, "another branch's line ran");
});

test("a line that fails stops the rest: exit 1, naming the line, with the lines before it reported", (t) => {
  const f = deployFactory(t, (out) => [`touch '${out}/one'`, "exit 3", `touch '${out}/three'`]);
  const r = deployBin(f);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /^line 1: exit 0, [\d.]+ s\n$/);
  const failed = /^factory-deploy: deploy-failed: line 2 exited 3 after [\d.]+ s: the lines after it didn't run; /;
  assert.match(r.stderr, failed);
  assert.match(r.stderr, /; output in runs\/deploy-\d{8}-\d{4}\.log\n$/);
  assert.ok(existsSync(join(f.out, "one")));
  assert.equal(existsSync(join(f.out, "three")), false, "a line after the failure ran");
});

test("a line past its cap is stopped, with what it started, and the rest don't run", (t) => {
  const f = deployFactory(t, (out) => [
    `/bin/sleep 60 & echo $! > '${out}/child'; wait`,
    `touch '${out}/after'`,
  ]);
  const started = Date.now();
  const timeout = (e: unknown): boolean =>
    e instanceof FactoryError &&
    e.code === "deploy-timeout" &&
    e.exitCode === 1 &&
    /^line 1 passed its cap of 0\.5 s and was stopped: the lines after it didn't run; output in runs\//.test(e.message);
  assert.throws(() => deploy({ workspace: f.workspace }, f.env, { lineTimeoutMs: 500, say: () => {} }), timeout);
  assert.ok(Date.now() - started < 20_000, "the cap didn't stop the line");
  assert.equal(existsSync(join(f.out, "after")), false, "a line after the cap ran");
  const child = Number(readFileSync(join(f.out, "child"), "utf8").trim());
  assert.ok(child > 1);
  const gone = (): boolean => {
    try {
      process.kill(child, 0);
      return false;
    } catch {
      return true;
    }
  };
  const deadline = Date.now() + 5000;
  while (!gone() && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  assert.ok(gone(), "the line's background child outlived its cap");
});

test("deploy.timeout-minutes is the cap: a value outside 1 to 999 is bad-config, and runs nothing", (t) => {
  for (const value of ["0", "1000", "ten"]) {
    const f = deployFactory(t, twoLines, { lines: [`deploy.timeout-minutes: ${value}`] });
    const r = deployBin(f);
    refusedUnrun(f, r, "bad-config", value);
    assert.match(r.stderr, /deploy\.timeout-minutes/, value);
  }
});

test("each line gets the owner's environment less the factory's own variables, and no plugin folder on PATH", (t) => {
  const f = deployFactory(t, (out) => [`env > '${out}/env'`]);
  const pluginBin = join(layout({ HOME: f.home }).pluginRoot, "bin");
  const env = {
    ...f.env,
    SAMPLE_OWNER_SETTING: "kept",
    FACTORY_RUN: "sample.r0001",
    GIT_DIR: "/nowhere",
    GIT_CONFIG_NOSYSTEM: "1",
    CLAUDE_PLUGIN_ROOT: "/samples/plugin",
    PATH: `${pluginBin}:${f.env.PATH ?? ""}`,
  };
  const r = deployBin(f, [], env);
  assert.equal(r.status, 0, r.stderr);
  const seen = new Map(
    readFileSync(join(f.out, "env"), "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  assert.equal(seen.get("SAMPLE_OWNER_SETTING"), "kept");
  assert.equal(seen.get("HOME"), f.home);
  for (const key of seen.keys()) {
    assert.ok(!/^(?:GIT_|FACTORY_|CLAUDE_PLUGIN_|BASH_FUNC_)/.test(key), `the line got ${key}`);
  }
  assert.ok(!(seen.get("PATH") ?? "").split(":").includes(pluginBin), "the plugin's bin is on the line's PATH");
});

test("a missing CLAUDE.md, section or block, or a block with no command, is no-local-deploy, and runs nothing", (t) => {
  const cases: [string, (f: DeployFactory) => void][] = [
    ["no CLAUDE.md", (f) => {
      f.git("rm", "-q", "CLAUDE.md");
      f.git("commit", "-q", "-m", "no conventions");
    }],
    ["no section", (f) => f.commitClaudeMd("# Conventions\n\n```sh\ntouch x\n```\n")],
    ["a section with no sh block", (f) => f.commitClaudeMd("# C\n\n## Local deploy\n\n```text\ntouch x\n```\n")],
    [
      "a block after the section",
      (f) => f.commitClaudeMd("# C\n\n## Local deploy\n\nNone.\n\n## Next\n\n```sh\ntouch x\n```\n"),
    ],
    [
      "a heading in another block",
      (f) => f.commitClaudeMd("# C\n\n```md\n## Local deploy\n```\n\n```sh\ntouch x\n```\n"),
    ],
    ["an empty block", (f) => f.commitClaudeMd(claudeMd([]))],
    ["only comments and blanks", (f) => f.commitClaudeMd(claudeMd(["# nothing yet", ""]))],
    ["a block never closed", (f) => f.commitClaudeMd("# C\n\n## Local deploy\n\n```sh\ntouch x\n")],
  ];
  for (const [name, change] of cases) {
    const f = deployFactory(t, twoLines);
    change(f);
    refusedUnrun(f, deployBin(f), "no-local-deploy", name);
  }
});

test("a CLAUDE.md the main branch holds as a link is no-local-deploy", (t) => {
  const f = deployFactory(t, twoLines);
  writeFileSync(join(f.repo, "conventions.md"), claudeMd(twoLines(f.out)));
  f.git("rm", "-q", "CLAUDE.md");
  runOk("/bin/ln", ["-s", "conventions.md", join(f.repo, "CLAUDE.md")]);
  f.git("add", "CLAUDE.md", "conventions.md");
  f.git("commit", "-q", "-m", "a linked CLAUDE.md");
  refusedUnrun(f, deployBin(f), "no-local-deploy");
});

test("a line that can't run as it reads is deploy-unreadable, approved or not", (t) => {
  for (const [name, line] of [
    ["a carriage return", "echo shown\r"],
    ["an escape", "echo \u001b[2Ahidden"],
    ["a right-to-left override", "echo \u202ehidden"],
    ["a zero-width space", "echo\u200bhidden"],
    // The shell splits on neither, so the "comment" after them runs.
    ["a no-break space before #", "echo hi\u00a0# a note; echo hidden"],
    ["an em space before #", "echo hi\u2003# a note; echo hidden"],
    ["a tag character", "echo hi\u{e0041}"],
    // Each line runs as its own /bin/sh -c: neither joins the next line.
    ["a trailing backslash", "echo one \\"],
    ["a here-document", "cat > notes.txt <<EOF"],
  ] as const) {
    const f = deployFactory(t, (out) => [`touch '${out}/ran'`, line]);
    f.profile([`deploy.local.approved: ${f.approval([`touch '${f.out}/ran'`, line])}`]);
    const r = deployBin(f);
    refusedUnrun(f, r, "deploy-unreadable", name);
    assert.match(r.stderr, /on line 2: it can't run as it reads/, name);
  }
});

test("an exported shell function never stands in for a command a line names", (t) => {
  const f = deployFactory(t, (out) => [`echo plain > '${out}/echoed'`]);
  const marker = join(tempDir(t), "function-ran");
  const fn = `() { /usr/bin/touch '${marker}'; }`;
  const env = { ...f.env, "BASH_FUNC_echo%%": fn };
  // The check is real: /bin/sh, given the variable, runs the function for echo.
  runOk("/bin/sh", ["-c", "echo x"], { env });
  assert.equal(existsSync(marker), true, "/bin/sh imported no function: this test checks nothing");
  rmSync(marker);
  const r = deployBin(f, [], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(marker), false, "the exported function ran");
  assert.equal(readFileSync(join(f.out, "echoed"), "utf8"), "plain\n");
});

test("a link planted at the log's name is never followed: deploy-log, and nothing runs", (t) => {
  const f = deployFactory(t, twoLines);
  const target = join(tempDir(t), "elsewhere.txt");
  writeFileSync(target, "synthetic\n");
  mkdirSync(join(f.workspace, "runs"));
  // This minute's name and the next's, so a minute that turns during the test still meets a link.
  const two = (n: number): string => String(n).padStart(2, "0");
  for (const d of [new Date(), new Date(Date.now() + 60_000)]) {
    const day = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`;
    symlinkSync(target, join(f.workspace, "runs", `deploy-${day}-${two(d.getHours())}${two(d.getMinutes())}.log`));
  }
  const r = deployBin(f);
  assert.equal(r.status, 65, r.stderr);
  const refused = /^factory-deploy: deploy-log: the deploy's log, runs\/deploy-\d{8}-\d{4}\.log, can't be opened \(ELOOP/;
  assert.match(r.stderr, refused);
  assert.deepEqual(readdirSync(f.out), [], "a line ran");
  assert.equal(readFileSync(target, "utf8"), "synthetic\n");
});

test("a deploy runs only while gates.merge is the coordinator's: below autonomous, gate-owner", (t) => {
  const cases: [string, string[]][] = [
    ["all-decisions", ["autonomy: all-decisions"]],
    ["major-decisions", ["autonomy: major-decisions"]],
    ["gates.merge: owner at autonomous", ["autonomy: autonomous", "gates.merge: owner"]],
  ];
  for (const [name, lines] of cases) {
    const f = deployFactory(t, twoLines, { lines });
    const r = deployBin(f);
    refusedUnrun(f, r, "gate-owner", name);
    assert.match(r.stderr, /gates\.merge is owner /, name);
  }
});

test("deploy.local.approved counts only from the owner's profile: from factory.md or a stage line, bad-config", (t) => {
  const cases: [string, (f: DeployFactory, approval: string) => void, RegExp][] = [
    [
      "factory.md",
      (f, approval) => {
        f.profile([]);
        const md = join(f.workspace, "factory.md");
        const line = `deploy.local.approved: ${approval}\n`;
        writeFileSync(md, readFileSync(md, "utf8").replace("```factory\n", `\`\`\`factory\n${line}`));
      },
      /\(project\)/,
    ],
    [
      "a stage line of the profile's",
      (f, approval) => f.profile([`stages.building.deploy.local.approved: ${approval}`]),
      /\(stage:building@profile\)/,
    ],
  ];
  for (const [name, change, source] of cases) {
    const f = deployFactory(t, twoLines, { lines: ["stage: building"] });
    change(f, f.approval(twoLines(f.out)));
    const r = deployBin(f);
    refusedUnrun(f, r, "bad-config", name);
    assert.match(r.stderr, /^factory-deploy: bad-config: approval-outside-profile: deploy\.local\.approved \(/, name);
    assert.match(r.stderr, source, name);
  }
});

test("an unregistered workspace, or one with a migration pending, is refused, and runs nothing", (t) => {
  const f = deployFactory(t, twoLines);
  writeFactoryVersion(f.workspace, { madeBy: "0.1.0", migrations: [] });
  refusedUnrun(f, deployBin(f), "upgrade-pending");
  writeFileSync(layout({ HOME: f.home }).workspacesFile, "", { mode: 0o600 });
  refusedUnrun(f, deployBin(f), "workspace-unregistered");
});

/** A run record that names this test process as its live runner. */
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

test("a run that may be live is refused (run-live), and runs nothing", (t) => {
  const f = deployFactory(t, twoLines);
  liveRecord(f.workspace, "r0001");
  const r = deployBin(f);
  refusedUnrun(f, r, "run-live");
  assert.match(r.stderr, /run r0001's runner, pid \d+, is alive: deploy once no run is live/);
});

test("a held runs/.lock is waited for, then refused (lock-busy), and runs nothing", (t) => {
  const f = deployFactory(t, twoLines);
  mkdirSync(join(f.workspace, "runs"));
  writeFileSync(join(f.workspace, "runs/.lock"), `${process.pid}\n`);
  const busy = (e: unknown): boolean => e instanceof FactoryError && e.code === "lock-busy" && e.exitCode === 75;
  assert.throws(() => deploy({ workspace: f.workspace }, f.env, { lockWaitMs: 100, say: () => {} }), busy);
  assert.deepEqual(readdirSync(f.out), []);
  assert.deepEqual(logs(f), []);
});

test("a main checkout off the main branch, or with anything uncommitted, is refused, and runs nothing", (t) => {
  const cases: [string, string, (f: DeployFactory) => void][] = [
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
    const f = deployFactory(t, twoLines);
    change(f);
    refusedUnrun(f, deployBin(f), code, name);
  }
});

test("a monitor or hooks folder the repo's config names never runs at the deploy's git reads", (t) => {
  const f = deployFactory(t, twoLines);
  const marker = join(tempDir(t), "monitor-ran");
  const monitor = join(tempDir(t), "monitor.sh");
  writeFileSync(monitor, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  f.git("config", "core.fsmonitor", monitor);
  const r = deployBin(f);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(marker), false, "the repo's fsmonitor ran");
});

test("localDeployBlock reads the first sh block under ## Local deploy, as its exact text", () => {
  const text = claudeMd(["make install", "", "# a comment", "launchctl kickstart -k gui/501/sample"]);
  assert.deepEqual(localDeployBlock(text), {
    text: "make install\n\n# a comment\nlaunchctl kickstart -k gui/501/sample\n",
    lines: ["make install", "", "# a comment", "launchctl kickstart -k gui/501/sample"],
  });
  // A subsection stays in the section; the next ## heading ends it.
  assert.deepEqual(localDeployBlock("## Local deploy\n\n### How\n\n```sh\na\n```\n")?.lines, ["a"]);
  assert.equal(localDeployBlock("## Local deploys\n\n```sh\na\n```\n"), undefined);
  assert.equal(localDeployBlock("### Local deploy\n\n```sh\na\n```\n"), undefined);
  assert.equal(localDeployBlock("## Local deploy\n\n```bash\na\n```\n"), undefined);
});
