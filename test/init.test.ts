import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { parseFactoryBlock } from "../src/config/parse.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { canonicalLoose, layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { HIDDEN_PHRASES, tokens } from "../src/guard/text.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { currentFactoryVersion, formatFactoryVersion } from "../src/upgrade/state.ts";
import { parseInitArgs } from "../src/init/cli.ts";
import { NEXT_INTAKE, NEXT_ONBOARDING, holdsWork, planInit } from "../src/init/plan.ts";
import type { Action } from "../src/init/plan.ts";
import { applyInit } from "../src/init/apply.ts";
import { makeOwned } from "../src/lib/owned.ts";
import { superpowersInstalled, toolChecks } from "../src/init/checks.ts";
import { VERIFIED_CLAUDE, workerLoggedIn } from "../src/engines/claude.ts";
import { VERIFIED_COPILOT, copilotProgram } from "../src/engines/copilot.ts";
import { PASSED_ENV, workerPathOf } from "../src/run/env.ts";
import { ENGINES } from "../src/engines/index.ts";
import { recordedProject, recordedRepo } from "../src/config/repo-record.ts";
import { coordinatorDeny, coordinatorRules } from "../src/init/permissions.ts";
import { runBin } from "./helpers/cli.ts";
import { ADDED_BELOW_RUNNER, installFakeClaude } from "./helpers/fake-claude.ts";
import type { FakeBehavior } from "./helpers/fake-claude.ts";
import { installStandIn, workerCopilot } from "./helpers/stand-in.ts";
import type { CopilotBehavior } from "./helpers/stand-in.ts";
import { gitEnv, listing, tempDir, tempHome } from "./helpers/tmp.ts";
import { SYNTHETIC_TOKEN, alive, until, writeToken } from "./helpers/factory.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The workspace files the brief lists; every one exists after `factory-init`. */
const WORKSPACE_FILES = [
  "CLAUDE.md",
  "factory.md",
  "factory-changes.md",
  "metrics.md",
  ".gitignore",
  ".claude/settings.json",
  "ledger/progress.md",
  "ledger/rulings.md",
  "factory-version",
];

interface Env {
  home: string;
  env: NodeJS.ProcessEnv;
  git: (dir: string, ...args: string[]) => string;
}

/**
 * A temp HOME (or `home`), with the fake `claude` and the stand-in `copilot` (behaving as `c`)
 * first on PATH, so the stand-in shadows any real `copilot`.
 */
function setup(t: TestContext, b: FakeBehavior = {}, home = tempHome(t), c: CopilotBehavior = {}): Env {
  const bin = installStandIn(t, "copilot", c, installFakeClaude(t, b));
  const env: NodeJS.ProcessEnv = { ...gitEnv(home), PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` };
  delete env.CLAUDE_CONFIG_DIR;
  const git = (dir: string, ...args: string[]): string =>
    runOk("git", ["-C", dir, ...args], { env: gitEnv(home) }).stdout.trim();
  return { home, env, git };
}

function init(e: Env, args: string[]): { status: number | null; stdout: string; stderr: string } {
  return runBin("factory-init", args, { env: e.env, cwd: e.home });
}

/** The files of a folder, recursively, `.git` left out. */
function files(dir: string): string[] {
  return listing(dir).filter((l) => !l.startsWith(".git/") && !l.startsWith(".git "));
}

function factoryLines(text: string): Map<string, string> {
  return parseFactoryBlock(text, "test").entries;
}

test("new project: every workspace path exists; the workspace is a git repo with one commit; the repo has main with one commit holding CLAUDE.md", (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/demo");
  const r = init(e, ["demo", "--repo", repo]);
  assert.equal(r.status, 0, r.stderr);
  const ws = join(e.home, "factories/demo");
  for (const f of WORKSPACE_FILES) assert.ok(existsSync(join(ws, f)), `${f} is missing`);
  assert.equal(existsSync(join(ws, "scenarios")), false, "scenarios/ holds scenario files only, so setup makes none");
  assert.equal(existsSync(join(ws, "preferences.md")), false, "the owner's wishes live in memory, so setup makes no preferences.md");

  assert.equal(e.git(ws, "rev-list", "--count", "HEAD"), "1");
  assert.equal(e.git(ws, "status", "--porcelain"), "");
  assert.deepEqual(e.git(ws, "ls-files").split("\n").sort(), [...WORKSPACE_FILES].sort());

  assert.equal(e.git(repo, "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(e.git(repo, "rev-list", "--count", "main"), "1");
  assert.equal(e.git(repo, "ls-files"), "CLAUDE.md");
  assert.equal(e.git(repo, "status", "--porcelain"), "");
  assert.ok(readFileSync(join(repo, "CLAUDE.md"), "utf8").startsWith("# demo\n"));

  const project = factoryLines(readFileSync(join(ws, "factory.md"), "utf8"));
  assert.equal(project.get("project"), "demo");
  assert.equal(project.get("repo"), repo);
  assert.equal(project.get("stage"), "building");
  assert.equal(project.get("shape"), "unset");

  const settings = JSON.parse(readFileSync(join(ws, ".claude/settings.json"), "utf8")) as {
    enabledPlugins: Record<string, boolean>;
    permissions: { allow: string[] };
  };
  assert.equal(settings.enabledPlugins["software-factory@software-factory"], true);
  assert.equal(settings.enabledPlugins["superpowers@claude-plugins-official"], true);
  for (const tool of ["factory-run", "factory-config", "factory-guard", "factory-metrics", "factory-briefing"]) {
    assert.ok(settings.permissions.allow.includes(`Bash(${tool}:*)`), tool);
  }

  const ignore = readFileSync(join(ws, ".gitignore"), "utf8").split("\n");
  for (const line of ["runs/*/log.jsonl", "runs/*/stderr.log", "runs/*/failure.log", ".cache/"]) {
    assert.ok(ignore.includes(line), line);
  }
  const progress = readFileSync(join(ws, "ledger/progress.md"), "utf8");
  assert.match(progress, /^## \d{4}-\d\d-\d\d \d\d:\d\d — /m);
  assert.match(progress, /^- next: intake with the owner, then design this factory$/m);
  const result = progress.split("\n").find((line) => line.startsWith("- result: "));
  assert.equal(result, `- result: the workspace and the product repo are ready (plugin ${pluginVersion(root)})`);
  assert.equal(readFileSync(join(ws, "factory-version"), "utf8"), formatFactoryVersion(currentFactoryVersion(root)));
  assert.match(readFileSync(join(ws, "factory-changes.md"), "utf8"), /factory created from the defaults/);

  assert.match(r.stdout, /^profile: created .*profile\.md$/m);
  assert.match(r.stdout, /^repo: created$/m);
  assert.match(r.stdout, /^check superpowers: missing$/m);
  assert.match(r.stdout, /^check worker-login: missing$/m);
  assert.match(r.stdout, /^check code-root: ok$/m);
  assert.match(r.stdout, new RegExp(`^git-commit ${ws}$`, "m"));

  const l = layout({ HOME: e.home });
  assert.equal(readFileSync(l.workspacesFile, "utf8"), `${ws}\n`);
  assert.equal(statSync(l.workspacesFile).mode & 0o777, 0o600);
  assert.match(r.stdout, new RegExp(`^register ${l.workspacesFile}$`, "m"));
});

test("factory-init writes the coordinator's allow rules and acceptEdits, with the integration worktree as a directory", (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/My demo");
  const r = init(e, ["demo", "--repo", repo]);
  assert.equal(r.status, 0, r.stderr);
  const ws = join(e.home, "factories/demo");
  const text = readFileSync(join(ws, ".claude/settings.json"), "utf8");
  const template = JSON.parse(readFileSync(join(root, "templates/workspace/.claude/settings.json"), "utf8")) as {
    enabledPlugins: Record<string, boolean>;
    permissions: { allow: string[] };
  };
  const integration = join(layout({ HOME: e.home }).worktreesRoot, "demo/integration");
  const rules = coordinatorRules({ workspace: ws, repo, integration });
  const settings = JSON.parse(text) as typeof template & {
    permissions: { defaultMode?: string; additionalDirectories?: string[]; deny?: string[] };
  };
  assert.deepEqual(settings.permissions.allow, [
    ...template.permissions.allow,
    ...rules.filter((rule) => !template.permissions.allow.includes(rule)),
  ]);
  assert.equal(settings.permissions.defaultMode, "acceptEdits");
  assert.deepEqual(settings.permissions.additionalDirectories, [integration]);
  const config = realpathSync(layout({ HOME: e.home }).configRoot);
  assert.deepEqual(settings.permissions.deny, coordinatorDeny({ workspace: ws, repo, integration, config }));
  assert.ok(settings.permissions.deny.includes(`Edit(/${ws}/.git/**)`));
  assert.deepEqual(settings.enabledPlugins, template.enabledPlugins);
  assert.ok(settings.permissions.allow.includes(`Bash(git -C '${repo}' ls-files:*)`));
  assert.equal(text, `${JSON.stringify(settings, null, 2)}\n`);
  // Ruling S11: the workspace records the repo it was made for, where its coordinator can't edit it.
  assert.equal(recordedRepo(ws, gitEnv(e.home)), canonicalLoose(repo));
  // And its project's name beside it (ruling S19), which a replay of migration 0001 checks factory.md against.
  assert.equal(recordedProject(ws, gitEnv(e.home)), "demo");
});

test("factory-init makes the workspace's memory/, the shared store's folder, the project's waivers folder and the gate's, each 0700", (t) => {
  // A permissive umask, inherited by factory-init: a plain mkdir would leave each folder 0755.
  const umask = process.umask(0o022);
  t.after(() => process.umask(umask));
  const e = setup(t);
  const r = init(e, ["demo", "--repo", join(e.home, "repos/demo")]);
  assert.equal(r.status, 0, r.stderr);
  const l = layout({ HOME: e.home });
  const ws = join(e.home, "factories/demo");
  for (const dir of [
    join(ws, "memory"),
    join(l.configRoot, "memory"),
    join(l.configRoot, "waivers"),
    join(l.configRoot, "waivers/demo"),
    join(l.configRoot, "gate"),
  ]) {
    const st = lstatSync(dir);
    assert.ok(st.isDirectory(), `${dir} is a folder`);
    assert.equal(st.mode & 0o777, 0o700, `${dir} is the owner's alone`);
  }
  assert.equal(e.git(ws, "status", "--porcelain"), "");
});

for (const [rel, code] of [
  ["memory", "memory-unreadable"],
  ["waivers", "waiver-unreadable"],
  ["gate", "gate-unconfirmed"],
] as const) {
  test(`a shared ${rel} folder that is a link refuses init (${code}), with nothing written`, (t) => {
    const e = setup(t);
    const l = layout({ HOME: e.home });
    const elsewhere = join(e.home, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(dirname(join(l.configRoot, rel)), { recursive: true });
    symlinkSync(elsewhere, join(l.configRoot, rel));
    const before = listing(e.home);
    const r = init(e, ["demo", "--repo", join(e.home, "repos/demo")]);
    assert.equal(r.status, 65, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`^factory-init: ${code}: `, "m"));
    assert.deepEqual(listing(e.home), before, "nothing written");
    assert.deepEqual(readdirSync(elsewhere), []);
  });
}

for (const [what, make] of [
  ["an empty folder", (at: string): void => void mkdirSync(at, { recursive: true })],
  [
    "a folder holding a waiver",
    (at: string): void => {
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, "notesexport.md"), "# Waivers: notesexport\n");
    },
  ],
  [
    "a link",
    (at: string): void => {
      const elsewhere = join(dirname(dirname(at)), "elsewhere");
      mkdirSync(elsewhere, { recursive: true });
      symlinkSync(elsewhere, at);
    },
  ],
] as const) {
  test(`a project's waivers folder there already, as ${what}, refuses init (waivers-exist), naming it, with nothing written`, (t) => {
    const e = setup(t);
    const at = join(layout({ HOME: e.home }).configRoot, "waivers/demo");
    mkdirSync(dirname(at), { recursive: true });
    make(at);
    const before = listing(e.home);
    const r = init(e, ["demo", "--repo", join(e.home, "repos/demo")]);
    assert.equal(r.status, 65, r.stdout + r.stderr);
    assert.match(r.stderr, /^factory-init: waivers-exist: /m);
    assert.ok(r.stderr.includes(at), r.stderr);
    assert.match(r.stderr, /pick another project name, or move that folder away/);
    assert.deepEqual(listing(e.home), before, "nothing written");
  });
}

test("a protected folder that turns up between the plan and its mkdir: a link is refused with its reader's code and never followed", async (t) => {
  const e = setup(t);
  mkdirSync(join(e.home, ".config/software-factory"), { recursive: true });
  const l = layout({ HOME: e.home });
  const plan = planInit({ project: "demo", repo: join(e.home, "repos/demo"), dryRun: false }, l, e.env);
  const elsewhere = join(e.home, "elsewhere");
  mkdirSync(elsewhere);
  chmodSync(elsewhere, 0o755);
  symlinkSync(elsewhere, join(l.configRoot, "gate"));
  await assert.rejects(applyInit(plan, e.env), (err: unknown) => {
    assert.ok(err instanceof FactoryError, String(err));
    assert.equal(err.code, "gate-unconfirmed");
    assert.equal(err.exitCode, 65);
    return true;
  });
  assert.equal(statSync(elsewhere).mode & 0o777, 0o755, "the link's target is not re-moded");
  assert.ok(lstatSync(join(l.configRoot, "gate")).isSymbolicLink(), "the link, not this run's, is left");
  assert.equal(existsSync(join(e.home, "factories/demo")), false, "the run is undone");
});

test("a protected folder that turns up between the plan and its mkdir as a folder is kept as it is, never re-moded", async (t) => {
  const umask = process.umask(0o022);
  t.after(() => process.umask(umask));
  const e = setup(t);
  mkdirSync(join(e.home, ".config/software-factory"), { recursive: true });
  const l = layout({ HOME: e.home });
  const plan = planInit({ project: "demo", repo: join(e.home, "repos/demo"), dryRun: false }, l, e.env);
  const gate = join(l.configRoot, "gate");
  mkdirSync(gate);
  chmodSync(gate, 0o755);
  await applyInit(plan, e.env);
  assert.equal(statSync(gate).mode & 0o777, 0o755, "a folder this run didn't make keeps its mode");
  assert.equal(statSync(join(l.configRoot, "memory")).mode & 0o777, 0o700, "one it made is 0700");
});

test("a project's waivers folder that turns up between the plan and its mkdir refuses (waivers-exist), and is left as it is", async (t) => {
  const e = setup(t);
  mkdirSync(join(e.home, ".config/software-factory"), { recursive: true });
  const l = layout({ HOME: e.home });
  const plan = planInit({ project: "demo", repo: join(e.home, "repos/demo"), dryRun: false }, l, e.env);
  const waivers = join(l.configRoot, "waivers/demo");
  mkdirSync(waivers, { recursive: true });
  writeFileSync(join(waivers, "notesexport.md"), "# Waivers: notesexport\n");
  await assert.rejects(applyInit(plan, e.env), (err: unknown) => {
    assert.ok(err instanceof FactoryError, String(err));
    assert.equal(err.code, "waivers-exist");
    assert.equal(err.exitCode, 65);
    assert.ok(err.message.includes(waivers), err.message);
    return true;
  });
  assert.equal(readFileSync(join(waivers, "notesexport.md"), "utf8"), "# Waivers: notesexport\n");
  assert.equal(existsSync(join(e.home, "factories/demo")), false, "the run is undone");
});

test("a config folder that is a link to a real folder inits: the shared folders are made in its target, and the deny rules name it", (t) => {
  const e = setup(t);
  const target = join(e.home, "dotfiles/software-factory");
  mkdirSync(target, { recursive: true });
  mkdirSync(join(e.home, ".config"), { recursive: true });
  symlinkSync(target, join(e.home, ".config/software-factory"));
  const r = init(e, ["demo", "--repo", join(e.home, "repos/demo")]);
  assert.equal(r.status, 0, r.stderr);
  const real = realpathSync(target);
  for (const rel of ["memory", "waivers", "waivers/demo", "gate"]) {
    assert.ok(lstatSync(join(real, rel)).isDirectory(), `${rel} is made in the link's target`);
  }
  const ws = join(e.home, "factories/demo");
  const deny = (JSON.parse(readFileSync(join(ws, ".claude/settings.json"), "utf8")) as { permissions: { deny: string[] } })
    .permissions.deny;
  assert.ok(deny.includes(`Edit(/${join(real, "gate")}/**)`), deny.join("\n"));
  // A layout that names the link itself, not its target, plans the same folders in the target.
  rmSync(join(real, "gate"), { recursive: true });
  const l = { ...layout({ HOME: e.home }), configRoot: join(e.home, ".config/software-factory") };
  const plan = planInit({ project: "again", repo: join(e.home, "repos/again"), dryRun: true }, l, e.env);
  assert.ok(
    plan.some((a) => a.kind === "mkdir" && a.path === join(real, "gate")),
    plan.map((a) => `${a.kind} ${a.path}`).join("\n"),
  );
});

test("init registers the workspace: appended to the list, as the file system spells it, and the list made 0600", (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  mkdirSync(l.configRoot, { recursive: true });
  writeFileSync(l.workspacesFile, "/elsewhere/one", { mode: 0o644 });
  const ws = join(e.home, "Spaces/demo");
  mkdirSync(ws, { recursive: true });
  // Given in another case on a case-insensitive volume, the line still has the folder's own spelling.
  const given = existsSync(join(e.home, "SPACES")) ? join(e.home, "SPACES/demo") : ws;
  const r = init(e, ["demo", "--repo", join(e.home, "repos/demo"), "--workspace", given]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(l.workspacesFile, "utf8"), `/elsewhere/one\n${ws}\n`);
  assert.equal(statSync(l.workspacesFile).mode & 0o777, 0o600, "the list is made the owner's alone");
});

test("register makes the list 0600 even when it already holds the line", async (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  const ws = join(e.home, "factories/demo");
  mkdirSync(l.configRoot, { recursive: true });
  writeFileSync(l.workspacesFile, `/elsewhere/one\n${ws}\n`);
  chmodSync(l.workspacesFile, 0o664);
  await applyInit([{ kind: "register", path: l.workspacesFile, detail: ws }], e.env);
  assert.equal(readFileSync(l.workspacesFile, "utf8"), `/elsewhere/one\n${ws}\n`);
  assert.equal(statSync(l.workspacesFile).mode & 0o777, 0o600);
});

test("an init that fails or is undone leaves no line in the list of workspaces", async (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  // A failure before the register step: the list is as it was.
  mkdirSync(l.configRoot, { recursive: true });
  writeFileSync(l.workspacesFile, "/elsewhere/one\n");
  const hooks = join(e.home, "hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const config = join(e.home, ".gitconfig");
  const plain = readFileSync(config, "utf8");
  writeFileSync(config, `${plain}[core]\n\thooksPath = ${hooks}\n`);
  const repo = join(e.home, "repos/demo");
  assert.equal(init(e, ["demo", "--repo", repo]).status, 1);
  assert.equal(readFileSync(l.workspacesFile, "utf8"), "/elsewhere/one\n");
  writeFileSync(config, plain);

  // The register step itself fails (the list is a folder): the workspace and repo are removed.
  rmSync(l.workspacesFile);
  mkdirSync(l.workspacesFile);
  const failed = init(e, ["demo", "--repo", repo]);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stderr, /register-failed/);
  assert.equal(existsSync(join(e.home, "factories/demo")), false);
  assert.equal(existsSync(repo), false);
  rmdirSync(l.workspacesFile);

  // A step after the register fails: the undo takes the line out, and the file when it made it.
  const ws = join(e.home, "factories/x");
  const taken = join(e.home, "taken");
  writeFileSync(taken, "");
  const after = (): Action[] => [
    { kind: "register", path: l.workspacesFile, detail: ws },
    { kind: "write", path: taken, detail: "" },
  ];
  await assert.rejects(applyInit(after(), e.env), /write/);
  assert.equal(existsSync(l.workspacesFile), false);
  writeFileSync(l.workspacesFile, "/elsewhere/one\n");
  await assert.rejects(applyInit(after(), e.env), /write/);
  assert.equal(readFileSync(l.workspacesFile, "utf8"), "/elsewhere/one\n");
});

test("no {{ placeholders are left anywhere", (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/demo");
  assert.equal(init(e, ["demo", "--repo", repo]).status, 0);
  const l = layout({ HOME: e.home });
  const written = [
    ...WORKSPACE_FILES.map((f) => join(e.home, "factories/demo", f)),
    join(repo, "CLAUDE.md"),
    l.profileFile,
  ];
  for (const f of written) assert.equal(readFileSync(f, "utf8").includes("{{"), false, f);
});

test("factory-guard over the new repo's whole history is clean; factory-config check passes in the new workspace", (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/demo");
  assert.equal(init(e, ["demo", "--repo", repo]).status, 0);
  const ws = join(e.home, "factories/demo");
  const guard = runBin("factory-guard", ["main", "--workspace", ws], { env: e.env, cwd: ws });
  assert.equal(guard.status, 0, guard.stdout + guard.stderr);
  assert.equal(guard.stdout, "guard: clean (1 commits)\n");
  const check = runBin("factory-config", ["check", "--workspace", ws], { env: e.env, cwd: ws });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(check.stdout, "");
});

test("the repo template holds none of the guard's hidden phrases", () => {
  const text = ` ${tokens(readFileSync(join(root, "templates/repo/CLAUDE.md"), "utf8")).join(" ")} `;
  for (const phrase of HIDDEN_PHRASES) assert.equal(text.includes(` ${tokens(phrase).join(" ")} `), false, phrase);
});

test("the profile template sets autonomy, the code root and auto-resume, and shows every role's model and effort commented out", () => {
  const defaults = factoryLines(readFileSync(join(root, "defaults/factory.md"), "utf8"));
  const text = readFileSync(join(root, "templates/profile.md"), "utf8");
  const profile = factoryLines(text);
  // Only these are set: a role line the profile set would beat the stages' lines of the defaults.
  const wanted = [...defaults].filter(([k]) => ["autonomy", "sandbox.code-root", "auto-resume"].includes(k));
  assert.deepEqual([...profile].sort(), wanted.sort());
  assert.deepEqual([...profile.keys()].sort(), ["auto-resume", "autonomy", "sandbox.code-root"]);
  assert.equal(profile.get("sandbox.code-root"), "~/repos");
  assert.equal(profile.get("auto-resume"), "off");
  // Every role's model and effort is there as a commented-out example, with the defaults' value.
  const block = /^```factory\n([\s\S]*?)^```$/m.exec(text)?.[1] ?? "";
  const examples = new Map(
    [...block.matchAll(/^# (roles\.[a-z-]+\.(?:model|effort)): (\S+)$/gm)].map((m) => [m[1] ?? "", m[2] ?? ""]),
  );
  const roleLines = [...defaults].filter(([k]) => /^roles\.[a-z-]+\.(model|effort)$/.test(k));
  assert.deepEqual([...examples].sort(), roleLines.sort());
  // The engine lines and the Copilot table, commented out, each after a line of prose.
  const engineLines = [
    "# engine: claude",
    "# roles.builder.engine: copilot",
    "# engines.claude.fable: available",
    "# engines.copilot.fable: available",
    "# engines.copilot.models.sonnet: claude-sonnet-5.5",
    "# engines.copilot.models.opus: claude-opus-5.5",
  ];
  const lines = block.split("\n");
  for (const line of engineLines) {
    const at = lines.indexOf(line);
    assert.ok(at > 0, `the template lacks ${line}`);
    assert.match(lines[at - 1] ?? "", /^# [A-Z].*[.:]$/, `${line} has no line of prose before it`);
  }
  assert.ok(!text.includes("<from the probes>"), "the template still holds <from the probes>");
  // Fable's key is named, with a placeholder: the tested seat has no Fable id to show.
  assert.ok(lines.includes("# engines.copilot.models.fable: <id>"), "the template doesn't name Copilot's Fable key");
  assert.ok(!/^# engines\.copilot\.models\.fable: (?!<id>$)/m.test(text), "the template maps a Fable id the tested seat lacks");
  assert.ok(!/^# models\.fable/m.test(text), "the template still names models.fable");
  assert.ok(!text.includes("at the same effort"), "the template still says the same effort");
});

test("the template's Copilot table, uncommented with engine: copilot, passes check with notes only", (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/demo");
  assert.equal(init(e, ["demo", "--repo", repo]).status, 0);
  const ws = join(e.home, "factories/demo");
  const l = layout({ HOME: e.home });
  const table = /^# (engines\.copilot\.models\.[a-z]+: [a-z0-9.-]+)$/gm;
  const template = readFileSync(join(root, "templates/profile.md"), "utf8");
  const uncommented = template.replace(table, "$1").replace(/^autonomy: /m, "engine: copilot\nautonomy: ");
  assert.equal([...template.matchAll(table)].length, 2);
  writeFileSync(l.profileFile, uncommented);
  const check = runBin("factory-config", ["check", "--workspace", ws], { env: e.env, cwd: ws });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  const lines = (check.stdout + check.stderr).split("\n").filter((line) => line !== "");
  for (const line of lines) assert.match(line, /^note /, line);
});

test("profile created when absent; byte-identical when present", (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  const r1 = init(e, ["one", "--repo", join(e.home, "repos/one")]);
  assert.equal(r1.status, 0, r1.stderr);
  assert.match(r1.stdout, new RegExp(`^profile: created ${l.profileFile}$`, "m"));
  assert.equal(readFileSync(l.profileFile, "utf8"), readFileSync(join(root, "templates/profile.md"), "utf8"));

  const mine = "# Mine\n\n```factory\nautonomy: guided\nroles.builder.effort: xhigh\n```\n";
  writeFileSync(l.profileFile, mine);
  const r2 = init(e, ["two", "--repo", join(e.home, "repos/two")]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /^profile: kept$/m);
  assert.equal(readFileSync(l.profileFile, "utf8"), mine);
});

test('adopt: an existing repo\'s HEAD, status and files are untouched; "no CLAUDE.md" is reported', (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/old");
  mkdirSync(repo, { recursive: true });
  e.git(repo, "init", "-q", "-b", "trunk");
  writeFileSync(join(repo, "a.txt"), "one\n");
  e.git(repo, "add", "a.txt");
  e.git(repo, "commit", "-q", "-m", "first");
  writeFileSync(join(repo, "a.txt"), "one, edited\n");
  writeFileSync(join(repo, "loose.txt"), "untracked\n");
  const before = { head: e.git(repo, "rev-parse", "HEAD"), branch: e.git(repo, "symbolic-ref", "HEAD") };
  const status = e.git(repo, "status", "--porcelain");
  const tree = files(repo);
  const refs = e.git(repo, "for-each-ref");

  const r = init(e, ["old", "--repo", repo]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^repo: adopted, no CLAUDE\.md$/m);
  assert.equal(r.stdout.includes(`git-init ${repo}`), false);
  assert.deepEqual(files(repo), tree);
  assert.equal(e.git(repo, "rev-parse", "HEAD"), before.head);
  assert.equal(e.git(repo, "symbolic-ref", "HEAD"), before.branch);
  assert.equal(e.git(repo, "status", "--porcelain"), status);
  assert.equal(e.git(repo, "for-each-ref"), refs);
  const project = factoryLines(readFileSync(join(e.home, "factories/old/factory.md"), "utf8"));
  assert.equal(project.get("main-branch"), "trunk");

  writeFileSync(join(repo, "CLAUDE.md"), "# old\n");
  const again = init(e, ["old2", "--repo", repo]);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^repo: adopted$/m);
});

test("adopt: a repo on main gets no main-branch line; a detached HEAD → 65", (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/onmain");
  mkdirSync(repo, { recursive: true });
  e.git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "one\n");
  e.git(repo, "add", "a.txt");
  e.git(repo, "commit", "-q", "-m", "first");
  const r = init(e, ["onmain", "--repo", repo]);
  assert.equal(r.status, 0, r.stderr);
  const project = factoryLines(readFileSync(join(e.home, "factories/onmain/factory.md"), "utf8"));
  assert.equal(project.has("main-branch"), false);

  e.git(repo, "checkout", "-q", "--detach");
  const detached = init(e, ["detached", "--repo", repo]);
  assert.equal(detached.status, 65, detached.stderr);
  assert.match(detached.stderr, /repo-detached/);
  assert.equal(existsSync(join(e.home, "factories/detached")), false);
});

/** A repo at `repos/<name>` on main with `paths` committed (each holding its own name), or no commit when none. */
function adoptedRepo(e: Env, name: string, paths: readonly string[]): string {
  const repo = join(e.home, "repos", name);
  mkdirSync(repo, { recursive: true });
  e.git(repo, "init", "-q", "-b", "main");
  for (const p of paths) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), `${p}\n`);
  }
  if (paths.length > 0) {
    e.git(repo, "add", "-A");
    e.git(repo, "commit", "-q", "-m", "first");
  }
  return repo;
}

test("factory-init refuses a repo where another worktree already holds the integration worktree's git folder's name (ruling S18)", (t) => {
  const e = setup(t);
  const repo = adoptedRepo(e, "taken", ["a.txt"]);
  // Another project's integration worktree of the same repo: git names its folder `integration` too.
  const other = join(e.home, "other-project/integration");
  e.git(repo, "worktree", "add", "-q", "--detach", other);
  const r = init(e, ["taken", "--repo", repo]);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /integration-taken/);
  assert.equal(existsSync(join(e.home, "factories/taken")), false, "nothing was made");
  // Its own worktree there is fine: the folder named is the one the rules name.
  const own = adoptedRepo(e, "own", ["a.txt"]);
  const l = layout({ HOME: e.home });
  e.git(own, "worktree", "add", "-q", "--detach", join(l.worktreesRoot, "own/integration"));
  const ok = init(e, ["own", "--repo", own]);
  assert.equal(ok.status, 0, ok.stderr);
});

/** The first `- next:` line of a workspace's ledger. */
function firstNext(e: Env, project: string): string | undefined {
  const progress = readFileSync(join(e.home, "factories", project, "ledger/progress.md"), "utf8");
  return progress.split("\n").find((line) => line.startsWith("- next: "));
}

/** The `repo:` lines of factory-init's output, in order. */
function repoLines(out: string): string[] {
  return out.split("\n").filter((line) => line.startsWith("repo: "));
}

const BOILERPLATE = ["README.md", "LICENSE", "CLAUDE.md", ".gitignore", ".gitattributes"];

test("holdsWork: top-level boilerplate, matched ignoring case, holds none; any other file, or any file in a folder, is work", () => {
  assert.equal(holdsWork([]), false);
  assert.equal(holdsWork(BOILERPLATE), false);
  assert.equal(holdsWork(["readme", "Readme.rst", "LICENSE-MIT", "license.txt", "claude.md", ".GitIgnore"]), false);
  for (const work of ["docs/README.md", "src/a.js", "a.txt", "CLAUDE.md.bak", ".gitmodules", "x/LICENSE"]) {
    assert.equal(holdsWork([...BOILERPLATE, work]), true, work);
  }
});

test("the ledger's first next line: the intake for a new repo or one without work, onboarding for one with work", (t) => {
  const e = setup(t);
  const created = init(e, ["fresh", "--repo", join(e.home, "repos/fresh")]);
  assert.equal(created.status, 0, created.stderr);
  assert.equal(NEXT_INTAKE, "intake with the owner, then design this factory");
  assert.equal(firstNext(e, "fresh"), "- next: intake with the owner, then design this factory");
  assert.deepEqual(repoLines(created.stdout), ["repo: created"]);

  const plain = init(e, ["plain", "--repo", adoptedRepo(e, "plain", BOILERPLATE)]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(firstNext(e, "plain"), "- next: intake with the owner, then design this factory");
  assert.deepEqual(repoLines(plain.stdout), ["repo: adopted"]);

  assert.equal(NEXT_ONBOARDING, "onboarding: survey the existing code");
  for (const [name, path] of [
    ["docs", "docs/README.md"],
    ["code", "src/a.js"],
  ] as const) {
    const r = init(e, [name, "--repo", adoptedRepo(e, name, [...BOILERPLATE, path])]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(firstNext(e, name), "- next: onboarding: survey the existing code");
    assert.deepEqual(repoLines(r.stdout), ["repo: adopted", "repo: holds work"], name);
  }
});

test("an adopted repo's uncommitted changes are counted by kind, never named", (t) => {
  const e = setup(t);
  const repo = adoptedRepo(e, "busy", ["README.md", "src/a.js", "src/old-name.js"]);
  // The owner's config may turn rename detection off; a rename still counts once.
  const config = join(e.home, ".gitconfig");
  writeFileSync(config, `${readFileSync(config, "utf8")}[status]\n\trenames = false\n`);
  writeFileSync(join(repo, "src/a.js"), "edited\n");
  writeFileSync(join(repo, "src/staged-new.js"), "new\n");
  e.git(repo, "add", "src/staged-new.js");
  e.git(repo, "mv", "src/old-name.js", "src/new-name.js");
  mkdirSync(join(repo, "loose"));
  writeFileSync(join(repo, "loose/one.txt"), "one\n");
  writeFileSync(join(repo, "loose/two.txt"), "two\n");
  const head = e.git(repo, "rev-parse", "HEAD");
  const status = e.git(repo, "status", "--porcelain");
  const tree = files(repo);

  const r = init(e, ["busy", "--repo", repo]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(repoLines(r.stdout), [
    "repo: adopted, no CLAUDE.md",
    "repo: holds work",
    "repo: uncommitted: 3 changed, 2 untracked",
  ]);
  for (const name of ["a.js", "staged-new", "old-name", "new-name", "loose", "one.txt", "two.txt"]) {
    assert.equal(r.stdout.includes(name), false, name);
  }
  assert.equal(e.git(repo, "rev-parse", "HEAD"), head);
  assert.equal(e.git(repo, "status", "--porcelain"), status);
  assert.deepEqual(files(repo), tree);

  const clean = init(e, ["clean", "--repo", adoptedRepo(e, "clean", ["src/a.js"])]);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout.includes("uncommitted"), false);
});

test("an adopted repo with no commits yet holds no work: init exits 0 and the ledger's next step is the intake", (t) => {
  const e = setup(t);
  const repo = adoptedRepo(e, "unborn", []);
  writeFileSync(join(repo, "notes.txt"), "not committed\n");
  const r = init(e, ["unborn", "--repo", repo]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(firstNext(e, "unborn"), "- next: intake with the owner, then design this factory");
  assert.deepEqual(repoLines(r.stdout), ["repo: adopted, no CLAUDE.md", "repo: uncommitted: 0 changed, 1 untracked"]);
  assert.equal(e.git(repo, "rev-list", "--all"), "");
});

test("--dry-run prints the same repo: lines and makes nothing", (t) => {
  const e = setup(t);
  const repo = adoptedRepo(e, "dry", ["src/a.js"]);
  writeFileSync(join(repo, "src/a.js"), "edited\n");
  writeFileSync(join(repo, "loose.txt"), "loose\n");
  const before = listing(e.home);
  const dry = init(e, ["dry", "--repo", repo, "--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual(listing(e.home), before);
  const lines = ["repo: adopted, no CLAUDE.md", "repo: holds work", "repo: uncommitted: 1 changed, 1 untracked"];
  assert.deepEqual(repoLines(dry.stdout), lines);
  const real = init(e, ["dry", "--repo", repo]);
  assert.equal(real.status, 0, real.stderr);
  assert.deepEqual(repoLines(real.stdout), lines);
});

test("adopt: a linked worktree or a submodule's checkout is refused as the runner would, and nothing is made", (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  const main = join(e.home, "repos/main");
  mkdirSync(main, { recursive: true });
  e.git(main, "init", "-q", "-b", "main");
  writeFileSync(join(main, "a.txt"), "one\n");
  e.git(main, "add", "a.txt");
  e.git(main, "commit", "-q", "-m", "first");
  const linked = join(e.home, "repos/linked");
  e.git(main, "worktree", "add", "-q", "-b", "side", linked);
  const wt = init(e, ["linked", "--repo", linked]);
  assert.equal(wt.status, 65, wt.stderr);
  assert.match(wt.stderr, /repo-is-worktree/);

  const outer = join(e.home, "repos/outer");
  mkdirSync(outer, { recursive: true });
  e.git(outer, "init", "-q", "-b", "main");
  e.git(outer, "-c", "protocol.file.allow=always", "submodule", "add", "-q", main, "sub");
  e.git(outer, "commit", "-q", "-m", "add sub");
  const sub = init(e, ["sub", "--repo", join(outer, "sub")]);
  assert.equal(sub.status, 65, sub.stderr);
  assert.match(sub.stderr, /objects-outside-repo/);

  assert.equal(existsSync(join(e.home, "factories")), false);
  assert.equal(existsSync(l.profileFile), false);
});

test("refusals: a new repo path inside another repo → 65 (repo-not-top)", (t) => {
  const e = setup(t);
  const outer = join(e.home, "repos/outer");
  mkdirSync(outer, { recursive: true });
  e.git(outer, "init", "-q", "-b", "main");
  const r = init(e, ["inner", "--repo", join(outer, "deep/inner")]);
  assert.equal(r.status, 65, r.stderr);
  assert.match(r.stderr, /repo-not-top/);
  assert.equal(existsSync(join(outer, "deep")), false);
  assert.equal(existsSync(join(e.home, "factories")), false);
});

test("a failure leaves nothing half-made: a failing global pre-commit hook; a rerun without it succeeds", (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  const hooks = join(e.home, "hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho 'hook says no' >&2\nexit 1\n", { mode: 0o755 });
  const config = join(e.home, ".gitconfig");
  const plain = readFileSync(config, "utf8");
  writeFileSync(config, `${plain}[core]\n\thooksPath = ${hooks}\n`);
  const repo = join(e.home, "repos/demo");
  const r = init(e, ["demo", "--repo", repo]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /git-failed/);
  assert.ok(r.stderr.includes(join(e.home, "factories/demo")), r.stderr);
  assert.equal(r.stderr.includes("left behind"), false, r.stderr);
  assert.deepEqual(readdirSync(e.home).sort(), [".gitconfig", "hooks"]);
  assert.equal(existsSync(l.profileFile), false);

  writeFileSync(config, plain);
  const again = init(e, ["demo", "--repo", repo]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(e.git(repo, "rev-list", "--count", "main"), "1");
});

test("a failure after the workspace is in place removes it, and the profile written before it", (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  // The repo's commit fails (its hook), the workspace's doesn't: the template sets no hooks there.
  const repo = join(e.home, "repos/demo");
  const hooks = join(e.home, "hooks");
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, "pre-commit"),
    '#!/bin/sh\ncase "$(git rev-parse --show-toplevel)" in */repos/.demo.init-*) exit 1 ;; esac\nexit 0\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(e.home, ".gitconfig"),
    `${readFileSync(join(e.home, ".gitconfig"), "utf8")}[core]\n\thooksPath = ${hooks}\n`,
  );
  const r = init(e, ["demo", "--repo", repo]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stderr.includes(repo), r.stderr);
  assert.equal(existsSync(join(e.home, "factories")), false);
  assert.equal(existsSync(join(e.home, "repos")), false);
  assert.equal(existsSync(l.profileFile), false);
  assert.equal(existsSync(l.configRoot), false);
});

test("an existing empty workspace and repo folder are filled in place", (t) => {
  const e = setup(t);
  const ws = join(e.home, "spaces/demo");
  const repo = join(e.home, "repos/demo");
  mkdirSync(ws, { recursive: true });
  mkdirSync(repo, { recursive: true });
  const r = init(e, ["demo", "--repo", repo, "--workspace", ws]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.includes(`mkdir ${ws}\n`), false);
  assert.equal(e.git(ws, "rev-list", "--count", "HEAD"), "1");
  assert.equal(e.git(repo, "ls-files"), "CLAUDE.md");
  assert.deepEqual(readdirSync(join(e.home, "spaces")), ["demo"]);
  assert.deepEqual(readdirSync(join(e.home, "repos")), ["demo"]);
});

for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const) {
  test(`${signal} to the process group mid-run still cleans up, then exits ${code}`, async (t) => {
    const e = setup(t);
    const l = layout({ HOME: e.home });
    const hooks = join(e.home, "hooks");
    const marker = join(e.home, "in-hook");
    mkdirSync(hooks);
    writeFileSync(
      join(hooks, "pre-commit"),
      `#!/bin/sh\ncase "$(git rev-parse --show-toplevel)" in */repos/.demo.init-*) : > '${marker}'; sleep 30 ;; esac\nexit 0\n`,
      { mode: 0o755 },
    );
    const config = join(e.home, ".gitconfig");
    writeFileSync(config, `${readFileSync(config, "utf8")}[core]\n\thooksPath = ${hooks}\n`);
    const child = spawn(join(root, "bin/factory-init"), ["demo", "--repo", join(e.home, "repos/demo")], {
      env: e.env,
      cwd: e.home,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    const exited = new Promise<number | null>((done) => child.on("close", (c) => done(c)));
    t.after(() => {
      try {
        process.kill(-(child.pid ?? 0), "SIGKILL");
      } catch {
        // Gone already.
      }
    });
    await until(() => existsSync(marker), 30_000);
    // The workspace is in place by now, and the profile was written before it.
    assert.ok(existsSync(join(e.home, "factories/demo/factory.md")));
    process.kill(-(child.pid ?? 0), signal);
    assert.equal(await exited, code, stderr);
    assert.match(stderr, /interrupted/);
    assert.equal(existsSync(join(e.home, "factories")), false);
    assert.equal(existsSync(join(e.home, "repos")), false);
    assert.equal(existsSync(l.profileFile), false);
    assert.deepEqual(readdirSync(e.home).sort(), [".gitconfig", "hooks", "in-hook"]);
  });
}

test("the workspace and a new repo get a plain mkdir's mode; a reused empty folder keeps its own", (t) => {
  const e = setup(t);
  const probe = join(tempDir(t), "probe");
  mkdirSync(probe);
  const plain = statSync(probe).mode & 0o7777;
  const repo = join(e.home, "repos/demo");
  assert.equal(init(e, ["demo", "--repo", repo]).status, 0);
  assert.equal(statSync(join(e.home, "factories/demo")).mode & 0o7777, plain);
  assert.equal(statSync(repo).mode & 0o7777, plain);

  const ws = join(e.home, "spaces/kept");
  mkdirSync(ws, { recursive: true });
  chmodSync(ws, 0o750);
  const r = init(e, ["kept", "--repo", join(e.home, "repos/kept"), "--workspace", ws]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(statSync(ws).mode & 0o7777, 0o750);
});

test("adopt: a repo given in another case on a case-insensitive volume is adopted, not refused", (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/old");
  mkdirSync(repo, { recursive: true });
  e.git(repo, "init", "-q", "-b", "main");
  const upper = join(e.home, "repos/OLD");
  if (!existsSync(upper)) {
    t.skip("the volume is case-sensitive");
    return;
  }
  const r = init(e, ["old", "--repo", upper]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^repo: adopted, no CLAUDE\.md$/m);
});

test("the workspace's first commit holds every written file, whatever the owner's global excludes", (t) => {
  const e = setup(t);
  const ignore = join(e.home, "ignore");
  writeFileSync(ignore, ".claude/\nmetrics.md\n");
  writeFileSync(
    join(e.home, ".gitconfig"),
    `${readFileSync(join(e.home, ".gitconfig"), "utf8")}[core]\n\texcludesFile = ${ignore}\n`,
  );
  const r = init(e, ["demo", "--repo", join(e.home, "repos/demo")]);
  assert.equal(r.status, 0, r.stderr);
  const ws = join(e.home, "factories/demo");
  assert.deepEqual(e.git(ws, "ls-files").split("\n").sort(), [...WORKSPACE_FILES].sort());
});

test('refusals: a non-empty workspace path → 65; a non-empty non-git repo path → 65; project "My Project" → 64', (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  const ws = join(e.home, "factories/busy");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, "note.txt"), "x\n");
  const busy = init(e, ["busy", "--repo", join(e.home, "repos/busy")]);
  assert.equal(busy.status, 65, busy.stderr);
  assert.match(busy.stderr, /workspace-not-empty/);

  const plain = join(e.home, "repos/plain");
  mkdirSync(plain, { recursive: true });
  writeFileSync(join(plain, "file.txt"), "x\n");
  const notGit = init(e, ["plain", "--repo", plain]);
  assert.equal(notGit.status, 65, notGit.stderr);
  assert.match(notGit.stderr, /^factory-init: repo-not-git: /m);
  assert.ok(notGit.stderr.includes(`factory-init --git-preview ${plain}`), notGit.stderr);

  const named = init(e, ["My Project", "--repo", join(e.home, "repos/mine")]);
  assert.equal(named.status, 64);
  assert.match(named.stderr, /usage: factory-init/);

  assert.equal(existsSync(join(e.home, "repos/busy")), false);
  assert.equal(existsSync(join(e.home, "factories/plain")), false);
  assert.equal(existsSync(l.profileFile), false);
});

test("refusals: a repo that would hold the workspace, or sit in the factories folder or the workers' Claude folder → 65", (t) => {
  const e = setup(t);
  const wide = init(e, ["wide", "--repo", join(e.home, "repos/wide"), "--workspace", join(e.home, "repos/wide/ws")]);
  assert.equal(wide.status, 65, wide.stderr);
  assert.match(wide.stderr, /repo-too-wide/);
  const inside = init(e, ["inside", "--repo", join(e.home, "factories/inside/repo")]);
  assert.equal(inside.status, 65, inside.stderr);
  assert.match(inside.stderr, /repo-placement/);
  // The workers' Claude folder, which workers write (ruling S16).
  const planted = init(e, ["planted", "--repo", join(e.home, ".config/software-factory/claude/repo")]);
  assert.equal(planted.status, 65, planted.stderr);
  assert.match(planted.stderr, /repo-placement: the product repo can't be in the workers' Claude folder/);
  assert.equal(existsSync(join(e.home, "factories")), false);
});

test("parseInitArgs: usage errors are 64; the workspace defaults to ~/factories/<project>", () => {
  const usage = (argv: string[]): void => {
    assert.throws(
      () => parseInitArgs(argv),
      (err: unknown) => err instanceof FactoryError && err.exitCode === 64,
    );
  };
  usage([]);
  usage(["demo"]);
  usage(["demo", "extra", "--repo", "/r"]);
  usage(["Demo", "--repo", "/r"]);
  usage(["demo", "--repo", "/r", "--bogus"]);
  usage(["demo", "--repo", "/r\nx"]);
  const a = parseInitArgs(["demo", "--repo", "/r", "--dry-run"]);
  assert.deepEqual(a, {
    project: "demo",
    repo: "/r",
    workspace: undefined,
    dryRun: true,
    gitInit: false,
    acceptFlagged: false,
  });
  const b = parseInitArgs(["demo", "--repo", "/r", "--workspace", "/w"]);
  assert.deepEqual(b, {
    project: "demo",
    repo: "/r",
    workspace: "/w",
    dryRun: false,
    gitInit: false,
    acceptFlagged: false,
  });
});

test("dry run lists the actions and creates nothing", (t) => {
  const e = setup(t);
  const before = listing(e.home);
  const repo = join(e.home, "repos/demo");
  const r = init(e, ["demo", "--repo", repo, "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(listing(e.home), before);
  const ws = join(e.home, "factories/demo");
  const l = layout({ HOME: e.home });
  for (const line of [
    `mkdir ${ws}`,
    `write ${join(ws, "factory.md")}`,
    `git-init ${ws}`,
    `git-commit ${ws}`,
    `mkdir ${repo}`,
    `git-init ${repo}`,
    `write ${join(repo, "CLAUDE.md")}`,
    `git-commit ${repo}`,
    `write ${l.profileFile}`,
    `register ${l.workspacesFile}`,
    "repo: created",
    "check worker-login: missing",
  ]) {
    assert.ok(r.stdout.split("\n").includes(line), line);
  }
  assert.match(r.stdout, /^dry run: nothing was changed$/m);
  // Planning alone changes nothing either.
  const plan = planInit({ project: "demo", repo, dryRun: true }, l, e.env);
  assert.deepEqual(
    plan.map((a) => `${a.kind} ${a.path}`),
    r.stdout.split("\n").filter((line) => /^(mkdir|write|git-init|git-commit|register) /.test(line)),
  );
  assert.deepEqual(listing(e.home), before);
});

test("checks: superpowers missing or installed", (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  assert.equal(superpowersInstalled(l), false);
  const file = join(e.home, ".claude/plugins/installed_plugins.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version: 2, plugins: { "other@x": [] } }));
  assert.equal(superpowersInstalled(l), false);
  writeFileSync(file, "{ not json");
  assert.equal(superpowersInstalled(l), false);
  writeFileSync(file, JSON.stringify({ version: 2, plugins: { "superpowers@claude-plugins-official": [{}] } }));
  assert.equal(superpowersInstalled(l), true);
  const r = init(e, ["demo", "--repo", join(e.home, "repos/demo"), "--dry-run"]);
  assert.match(r.stdout, /^check superpowers: installed$/m);
});

test("checks: worker-login ok or missing, with the login command printed; never an account detail", (t) => {
  const secret = "someone@example.invalid";
  const loggedIn = `${JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: secret, orgName: "Org" })}\n`;
  const home = tempHome(t);
  const l = layout({ HOME: home });
  const args = ["demo", "--repo", join(home, "repos/demo"), "--dry-run"];

  // No folder yet: missing, without running claude (which could make the folder).
  assert.equal(workerLoggedIn(l, setup(t, { authStatus: { exit: 0, out: loggedIn } }, home).env), "missing");
  mkdirSync(l.workerClaudeDir, { recursive: true });

  const ok = setup(t, { authStatus: { exit: 0, out: loggedIn, onlyFor: l.workerClaudeDir } }, home);
  assert.equal(workerLoggedIn(l, ok.env), "ok");
  const r = init(ok, args);
  assert.match(r.stdout, /^check worker-login: ok$/m);
  assert.equal(r.stdout.includes("auth login"), false);
  assert.equal((r.stdout + r.stderr).includes(secret), false);
  assert.equal((r.stdout + r.stderr).includes("Org"), false);

  // Logged in, but only for another folder: the check must pass CLAUDE_CONFIG_DIR.
  const other = setup(t, { authStatus: { exit: 0, out: loggedIn, onlyFor: "/elsewhere" } }, home);
  assert.equal(workerLoggedIn(l, other.env), "missing");

  const out = setup(t, {}, home);
  assert.equal(workerLoggedIn(l, out.env), "missing");
  const m = init(out, args);
  assert.match(m.stdout, /^check worker-login: missing$/m);
  const command = `CLAUDE_CONFIG_DIR=${l.workerClaudeDir} claude auth login --claudeai`;
  assert.ok(
    m.stdout.split("\n").some((line) => line.trim() === command),
    m.stdout,
  );

  // The workers' environment only: none of the owner's other variables, credentials least of all.
  const envFile = join(home, "seen-env.json");
  const seen = setup(t, { authStatus: { exit: 0, out: loggedIn, onlyFor: l.workerClaudeDir, envFile } }, home);
  const withKeys = { ...seen.env, ANTHROPIC_API_KEY: "synthetic-key", CLAUDE_CODE_OAUTH_TOKEN: "synthetic-token" };
  assert.equal(workerLoggedIn(l, withKeys), "ok");
  const got = JSON.parse(readFileSync(envFile, "utf8")) as Record<string, string>;
  assert.equal(got.ANTHROPIC_API_KEY, undefined);
  assert.equal(got.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(got.CLAUDE_CONFIG_DIR, l.workerClaudeDir);
  assert.equal(got.HOME, home);
  assert.ok(got.USER);
  const allowed = new Set(["HOME", "PATH", "LANG", "TERM", "USER", "CLAUDE_CONFIG_DIR", ...ADDED_BELOW_RUNNER]);
  assert.deepEqual(
    Object.keys(got).filter((k) => !allowed.has(k)),
    [],
  );

  const odd = setup(t, { authStatus: { exit: 3, out: "oops\n" } }, home);
  assert.equal(workerLoggedIn(l, odd.env), "unknown");
  const u = init(odd, args);
  assert.match(u.stdout, /^check worker-login: unknown$/m);
  assert.equal(workerLoggedIn(l, { ...ok.env, PATH: "/nonexistent" }), "unknown");
});

test("parseInitArgs: --check-login stands alone", () => {
  assert.deepEqual(parseInitArgs(["--check-login"]), { checkLogin: true });
  for (const argv of [
    ["--check-login", "demo"],
    ["--check-login", "--repo", "/r"],
    ["--check-login", "--workspace", "/w"],
    ["--check-login", "--dry-run"],
    ["demo", "--repo", "/r", "--check-login"],
  ]) {
    assert.throws(
      () => parseInitArgs(argv),
      (err: unknown) => err instanceof FactoryError && err.exitCode === 64,
      argv.join(" "),
    );
  }
});

test("factory-init --check-login prints only the workers' login checks, with the login command unless ok", (t) => {
  const secret = "someone@example.invalid";
  const loggedIn = `${JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: secret })}\n`;
  const home = tempHome(t);
  const l = layout({ HOME: home });
  const command = `CLAUDE_CONFIG_DIR=${l.workerClaudeDir} claude auth login --claudeai`;
  const lines = (stdout: string): string[] => stdout.split("\n").filter((line) => line !== "").map((x) => x.trim());
  // Copilot's token is in place: its line is ok, after Claude's.
  writeToken(home);
  const before = listing(home);

  // No folder yet: missing, with the command, and nothing made.
  const none = setup(t, { authStatus: { exit: 0, out: loggedIn } }, home);
  const m = init(none, ["--check-login"]);
  assert.equal(m.status, 0, m.stderr);
  assert.equal(m.stderr, "");
  assert.deepEqual(lines(m.stdout), [
    "check worker-login: missing",
    "the workers have a login of their own; the owner runs this in a terminal:",
    command,
    "check copilot-login: ok",
  ]);
  assert.deepEqual(listing(home), before);

  mkdirSync(l.workerClaudeDir, { recursive: true });
  const ok = setup(t, { authStatus: { exit: 0, out: loggedIn, onlyFor: l.workerClaudeDir } }, home);
  const r = init(ok, ["--check-login"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "check worker-login: ok\ncheck copilot-login: ok\n");
  assert.equal((r.stdout + r.stderr).includes(secret), false);

  const odd = setup(t, { authStatus: { exit: 3, out: "oops\n" } }, home);
  const u = init(odd, ["--check-login"]);
  assert.equal(u.status, 0, u.stderr);
  assert.deepEqual(lines(u.stdout), [
    "check worker-login: unknown",
    "the workers have a login of their own; the owner runs this in a terminal:",
    command,
    "check copilot-login: ok",
  ]);

  // A token in the caller's environment, or the caller's own config folder, never makes it ok.
  const tokenOnly = setup(t, { authStatus: { exit: 0, out: loggedIn, onlyWithEnv: "ANTHROPIC_API_KEY" } }, home);
  const withToken = { ...tokenOnly.env, ANTHROPIC_API_KEY: "synthetic-key" };
  const direct = spawnSync("claude", ["auth", "status"], { env: withToken, encoding: "utf8" });
  assert.equal(direct.status, 0, "the fake signs in with the token when it reaches it");
  const k = runBin("factory-init", ["--check-login"], { env: withToken, cwd: home });
  assert.equal(k.status, 0, k.stderr);
  assert.equal(lines(k.stdout)[0], "check worker-login: missing");
  const ownerDir = join(home, "owner-claude");
  const owners = setup(t, { authStatus: { exit: 0, out: loggedIn, onlyFor: ownerDir } }, home);
  const ownerEnv = { ...owners.env, CLAUDE_CONFIG_DIR: ownerDir };
  const o = runBin("factory-init", ["--check-login"], { env: ownerEnv, cwd: home });
  assert.equal(lines(o.stdout)[0], "check worker-login: missing");
});

test("factory-init prints the login command when the login check is unknown too", (t) => {
  const home = tempHome(t);
  const l = layout({ HOME: home });
  mkdirSync(l.workerClaudeDir, { recursive: true });
  const odd = setup(t, { authStatus: { exit: 3, out: "oops\n" } }, home);
  const r = init(odd, ["demo", "--repo", join(home, "repos/demo"), "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  const command = `CLAUDE_CONFIG_DIR=${l.workerClaudeDir} claude auth login --claudeai`;
  assert.match(r.stdout, /^check worker-login: unknown$/m);
  assert.ok(r.stdout.split("\n").some((line) => line.trim() === command), r.stdout);
});

test("checks: code-root ok when the repo is under sandbox.code-root, else outside with what to set", (t) => {
  const e = setup(t);
  const l = layout({ HOME: e.home });
  const inside = init(e, ["one", "--repo", join(e.home, "repos/one"), "--dry-run"]);
  assert.match(inside.stdout, /^check code-root: ok$/m);
  const r = init(e, ["two", "--repo", join(e.home, "code/two"), "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  const at = lines.indexOf(`check code-root: outside ${join(e.home, "repos")}`);
  assert.ok(at >= 0, r.stdout);
  assert.match(lines[at + 1] ?? "", /sandbox\.code-root/);
  assert.ok((lines[at + 1] ?? "").includes(l.profileFile));

  // The profile's code root is the one checked.
  mkdirSync(dirname(l.profileFile), { recursive: true });
  writeFileSync(l.profileFile, "# Mine\n\n```factory\nsandbox.code-root: ~/code\n```\n");
  const moved = init(e, ["three", "--repo", join(e.home, "code/three"), "--dry-run"]);
  assert.match(moved.stdout, /^check code-root: ok$/m);
});

test("the check lines name node, git, sandbox-exec and claude against the verified version", (t) => {
  const repo = (e: Env): string => join(e.home, "repos/demo");
  const newer = setup(t, { version: "9.9.9" });
  const r = init(newer, ["demo", "--repo", repo(newer), "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  assert.ok(lines.includes(`check claude: 9.9.9 (newer than the verified ${VERIFIED_CLAUDE})`), r.stdout);
  assert.ok(lines.some((line) => line.startsWith("check node: ")), r.stdout);
  assert.ok(lines.some((line) => line.startsWith("check git: ")), r.stdout);
  assert.ok(lines.includes("check sandbox-exec: present"), r.stdout);
  // After the checks that were there before.
  const code = lines.findIndex((line) => line.startsWith("check code-root: "));
  const node = lines.findIndex((line) => line.startsWith("check node: "));
  assert.ok(code >= 0 && node > code, r.stdout);

  const same = setup(t, { version: VERIFIED_CLAUDE });
  const s = init(same, ["demo", "--repo", repo(same), "--dry-run"]);
  assert.ok(s.stdout.split("\n").includes(`check claude: ${VERIFIED_CLAUDE} (the verified version)`), s.stdout);
  const older = setup(t, { version: "0.1.0" });
  const o = init(older, ["demo", "--repo", repo(older), "--dry-run"]);
  assert.ok(o.stdout.split("\n").includes(`check claude: 0.1.0 (older than the verified ${VERIFIED_CLAUDE})`), o.stdout);
});

/** The `check copilot-login:` line of `stdout` and the indented lines under it; [] when there is none. */
function copilotLoginBlock(stdout: string): string[] {
  const lines = stdout.split("\n");
  const at = lines.findIndex((line) => line.startsWith("check copilot-login:"));
  if (at < 0) return [];
  const block = [lines[at] ?? ""];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith("  ")) break;
    block.push(line);
  }
  return block;
}

const COPILOT_POINTER = `  only roles set to copilot need it: see the README's "The workers' login"`;

test("the helpers' PATH resolves copilot to the stand-in, never a real one, on the worker's PATH too", (t) => {
  const e = setup(t);
  const program = copilotProgram(e.env);
  assert.ok(program !== undefined, "no copilot on the helpers' PATH");
  assert.ok(existsSync(join(dirname(program), "stand-in-copilot.ts")), program);
  const found = spawnSync("/bin/sh", ["-c", "command -v copilot"], { env: e.env, encoding: "utf8" });
  assert.equal(found.stdout.trim(), program);
  // What factory-init's version check runs: the one on the worker's PATH.
  assert.equal(workerCopilot(e.env), program);
});

test("check copilot: not installed, and no login line", (t) => {
  const home = tempHome(t);
  // A PATH of one folder holding node and git only: no copilot, real or stand-in, can be found.
  const bin = tempDir(t);
  symlinkSync(process.execPath, join(bin, "node"));
  const git = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  assert.ok(git.startsWith("/"), "no git on the test's PATH");
  symlinkSync(git, join(bin, "git"));
  const env: NodeJS.ProcessEnv = { ...gitEnv(home), PATH: bin };
  delete env.CLAUDE_CONFIG_DIR;
  writeToken(home);
  // The bin/ shim needs dirname, which this PATH doesn't hold: run the CLI with node directly.
  const cli = (args: string[]) =>
    spawnSync(process.execPath, [join(root, "src/init/cli.ts"), ...args], { env, cwd: home, encoding: "utf8" });
  const r = cli(["demo", "--repo", join(home, "repos/demo"), "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split("\n");
  assert.ok(lines.includes("check copilot: not installed (optional)"), r.stdout);
  assert.equal(r.stdout.includes("check copilot-login:"), false, r.stdout);
  const c = cli(["--check-login"]);
  assert.equal(c.status, 0, c.stderr);
  assert.equal(c.stdout.includes("copilot"), false, c.stdout);
});

test("check copilot-login: missing, unusable and ok, and the version", (t) => {
  const home = tempHome(t);
  const args = ["demo", "--repo", join(home, "repos/demo"), "--dry-run"];
  const e = setup(t, {}, home);

  const m = init(e, args);
  assert.equal(m.status, 0, m.stderr);
  assert.deepEqual(copilotLoginBlock(m.stdout), ["check copilot-login: missing", COPILOT_POINTER]);
  const lines = m.stdout.split("\n").filter((line) => line !== "");
  // After the Claude workers' login, and the version check last of all.
  const worker = lines.findIndex((line) => line.startsWith("check worker-login:"));
  assert.ok(worker >= 0 && lines.indexOf("check copilot-login: missing") > worker, m.stdout);
  assert.equal(lines.at(-1), `check copilot: ${VERIFIED_COPILOT} (the verified version)`);

  writeToken(home, undefined, 0o644);
  const u = init(e, args);
  assert.equal(u.status, 0, u.stderr);
  assert.deepEqual(copilotLoginBlock(u.stdout), [
    "check copilot-login: unusable",
    "  the token file can be read by others (mode 0644): chmod 600 it",
    COPILOT_POINTER,
  ]);
  assert.equal((u.stdout + u.stderr).includes(SYNTHETIC_TOKEN), false);

  writeToken(home);
  const k = init(e, args);
  assert.equal(k.status, 0, k.stderr);
  assert.deepEqual(copilotLoginBlock(k.stdout), ["check copilot-login: ok"]);
  assert.equal((k.stdout + k.stderr).includes(SYNTHETIC_TOKEN), false);

  // No scratch home for the check (an unusable temp folder): unknown, and init still succeeds.
  const noTmp = init({ ...e, env: { ...e.env, TMPDIR: join(home, "no-such-folder") } }, args);
  assert.equal(noTmp.status, 0, noTmp.stderr);
  assert.ok(noTmp.stdout.split("\n").includes("check copilot: unknown"), noTmp.stdout);

  const newer = setup(t, {}, home, { version: "9.9.9" });
  const n = init(newer, args);
  assert.ok(n.stdout.split("\n").includes(`check copilot: 9.9.9 (newer than the verified ${VERIFIED_COPILOT})`), n.stdout);
});

test("--check-login prints both engines' login lines", (t) => {
  const home = tempHome(t);
  const l = layout({ HOME: home });
  const e = setup(t, {}, home);
  const r = init(e, ["--check-login"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split("\n").filter((line) => line !== ""), [
    "check worker-login: missing",
    "  the workers have a login of their own; the owner runs this in a terminal:",
    `  CLAUDE_CONFIG_DIR=${l.workerClaudeDir} claude auth login --claudeai`,
    "check copilot-login: missing",
    COPILOT_POINTER,
  ]);
  writeToken(home);
  assert.deepEqual(copilotLoginBlock(init(e, ["--check-login"]).stdout), ["check copilot-login: ok"]);
});

test("the version check runs in Copilot's checkEnv: the worker's PATH, its own scratch homes, removed after", (t) => {
  const home = tempHome(t);
  const tmp = tempDir(t);
  const envFile = join(tempDir(t), "version-env.json");
  const modesFile = join(tempDir(t), "modes.json");
  const f = setup(t, {}, home, {
    versionEnvFile: envFile,
    versionShell: `printf '{"home":"%s","tmp":"%s"}' "$(stat -f %Lp "$HOME")" "$(stat -f %Lp "$TMPDIR")" > '${modesFile}'`,
  });
  const env: NodeJS.ProcessEnv = {
    ...f.env,
    // The plugin's bin/, which a worker's PATH never holds.
    PATH: `${f.env.PATH ?? ""}:${join(root, "bin")}`,
    TMPDIR: tmp,
    LANG: "C",
    TERM: "xterm",
    USER: "someone",
    COPILOT_GITHUB_TOKEN: SYNTHETIC_TOKEN,
    GH_TOKEN: "synthetic-gh",
    COPILOT_HOME: join(home, ".copilot"),
    COPILOT_CACHE_HOME: join(home, "Library/Caches/copilot"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local/state"),
    SOME_OTHER: "x",
  };
  const r = runBin("factory-init", ["demo", "--repo", join(home, "repos/demo"), "--dry-run"], { env, cwd: home });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(readFileSync(envFile, "utf8")) as Record<string, string>;
  for (const key of PASSED_ENV) if (key !== "PATH" && key !== "HOME") assert.equal(got[key], env[key], key);
  const l = layout(env);
  assert.equal(got.PATH, workerPathOf(l, env, ENGINES));
  assert.equal((got.PATH ?? "").split(":").includes(join(root, "bin")), false, String(got.PATH));
  assert.equal(got.COPILOT_AUTO_UPDATE, "false");
  assert.equal(got.COPILOT_DISABLE_LOGIN_SHELL_ENV, "1");
  assert.equal(got.COPILOT_PLUGIN_DIR_ONLY, "true");
  const homes = [
    "HOME",
    "TMPDIR",
    "COPILOT_HOME",
    "COPILOT_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_STATE_HOME",
    "XDG_DATA_HOME",
  ];
  const scratch = dirname(got.COPILOT_HOME ?? "");
  assert.ok(scratch.startsWith(join(tmp, "sf-copilot-check-")), scratch);
  for (const key of homes) assert.ok((got[key] ?? "").startsWith(`${scratch}/`), `${key}: ${got[key]}`);
  // Never the owner's home, nor a shared temp folder: both are the scratch's own, made 0700.
  assert.equal(got.HOME, join(scratch, "home-root"));
  assert.equal(got.TMPDIR, join(scratch, "tmp"));
  assert.deepEqual(JSON.parse(readFileSync(modesFile, "utf8")), { home: "700", tmp: "700" });
  assert.equal(existsSync(scratch), false, "the scratch home is left behind");
  assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("sf-copilot-check-")), []);
  const allowed = new Set<string>([
    ...PASSED_ENV,
    "COPILOT_AUTO_UPDATE",
    "COPILOT_DISABLE_LOGIN_SHELL_ENV",
    "COPILOT_PLUGIN_DIR_ONLY",
    ...homes,
    ...ADDED_BELOW_RUNNER,
  ]);
  assert.deepEqual(Object.keys(got).filter((key) => !allowed.has(key)), []);
});

/** The `sf-copilot-check-*` folders in `dir`. */
function scratches(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith("sf-copilot-check-"));
}

/** A `copilot` in `dir` that, when run, makes `tripped` and prints a version. */
function tripwireCopilot(dir: string, tripped: string): void {
  writeFileSync(join(dir, "copilot"), `#!/bin/sh\ntouch '${tripped}'\necho 'GitHub Copilot CLI 1.0.117.'\n`);
  chmodSync(join(dir, "copilot"), 0o755);
}

test("the version check runs in its scratch folder, on absolute PATH entries only: a copilot in setup's cwd never runs", (t) => {
  const home = tempHome(t);
  const tmp = tempDir(t);
  const record = join(tempDir(t), "check.json");
  const f = setup(t, {}, home, { versionShell: `printf '{"cwd":"%s","path":"%s"}' "$(pwd -P)" "$PATH" > '${record}'` });
  // Setup's cwd holds a committed copilot, and PATH names the cwd first, as `.` and as an empty entry.
  const cwd = join(home, "work");
  mkdirSync(cwd);
  const tripped = join(tempDir(t), "tripped");
  tripwireCopilot(cwd, tripped);
  const env: NodeJS.ProcessEnv = { ...f.env, PATH: `.::${f.env.PATH ?? ""}`, TMPDIR: tmp };
  const r = runBin("factory-init", ["demo", "--repo", join(home, "repos/demo"), "--dry-run"], { env, cwd });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.split("\n").includes(`check copilot: ${VERIFIED_COPILOT} (the verified version)`), r.stdout);
  assert.equal(existsSync(tripped), false, "the cwd's copilot ran");
  const got = JSON.parse(readFileSync(record, "utf8")) as { cwd: string; path: string };
  assert.ok(got.cwd.startsWith(join(tmp, "sf-copilot-check-")) && dirname(got.cwd) === tmp, got.cwd);
  assert.deepEqual(got.path.split(":").filter((entry) => !entry.startsWith("/")), [], got.path);
  assert.deepEqual(scratches(tmp), []);
});

test("check copilot: a copilot that isn't GitHub's (AWS's prints `copilot version: v1.34.0`) is unknown", (t) => {
  const home = tempHome(t);
  for (const text of ["copilot version: v1.34.0\n", "GitHub Copilot CLI 1.0.117\n", "1.0.117\n"]) {
    const e = setup(t, {}, home, { versionText: text });
    const r = init(e, ["demo", "--repo", join(home, "repos/demo"), "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.split("\n").includes("check copilot: unknown"), `${JSON.stringify(text)}\n${r.stdout}`);
  }
});

test("a scratch the check can't remove: the line still reads the version, and a line names the folder", (t) => {
  const home = tempHome(t);
  const tmp = tempDir(t);
  const args = ["demo", "--repo", join(home, "repos/demo"), "--dry-run"];
  const verified = `check copilot: ${VERIFIED_COPILOT} (the verified version)`;
  // Folders made unwritable: unlocked (never through a link) and removed on the retry.
  const locked = setup(t, {}, home, {
    versionShell: 'mkdir -p "$COPILOT_HOME/a/b" && touch "$COPILOT_HOME/a/b/f" && ln -s / "$COPILOT_HOME/a/root" && chmod 500 "$COPILOT_HOME/a/b" "$COPILOT_HOME/a"',
  });
  const l = init({ ...locked, env: { ...locked.env, TMPDIR: tmp } }, args);
  assert.equal(l.status, 0, l.stderr);
  assert.equal(l.stdout.split("\n").filter((line) => line !== "").at(-1), verified, l.stdout);
  assert.deepEqual(scratches(tmp), []);

  // A file flagged immutable: no folder's mode frees it, so the folder stays, and is named.
  const stuck = setup(t, {}, home, { versionShell: 'mkdir -p "$COPILOT_HOME" && touch "$COPILOT_HOME/stuck" && chflags uchg "$COPILOT_HOME/stuck"' });
  try {
    const r = init({ ...stuck, env: { ...stuck.env, TMPDIR: tmp } }, args);
    assert.equal(r.status, 0, r.stderr);
    const [left] = scratches(tmp);
    assert.ok(left !== undefined, "the scratch went");
    assert.deepEqual(r.stdout.split("\n").filter((line) => line !== "").slice(-2), [
      verified,
      `  the version check's scratch folder was left behind: ${join(tmp, left)}`,
    ]);
  } finally {
    spawnSync("/usr/bin/chflags", ["-R", "nouchg", tmp]);
  }
});

for (const [signal, status] of [
  ["SIGTERM", 143],
  ["SIGHUP", 129],
  ["SIGQUIT", 131],
] as const) {
  test(`${signal} during the version check: its processes and its scratch are gone, and factory-init ends on the signal`, async (t) => {
    const home = tempHome(t);
    const tmp = tempDir(t);
    const ready = join(tempDir(t), "ready");
    const f = setup(t, {}, home, { versionShell: `echo $$ > '${ready}.tmp' && mv '${ready}.tmp' '${ready}' && exec sleep 30` });
    // No core file from SIGQUIT's default action: the shell sets the limit, then is factory-init.
    const child = spawn("/bin/sh", ["-c", 'ulimit -c 0 && exec "$0" "$@"', join(root, "bin/factory-init"), "demo", "--repo", join(home, "repos/demo"), "--dry-run"], {
      env: { ...f.env, TMPDIR: tmp },
      cwd: home,
      stdio: "ignore",
    });
    const ended = new Promise<[number | null, NodeJS.Signals | null]>((done) => child.on("exit", (code, sig) => done([code, sig])));
    await until(() => existsSync(ready));
    const sleeper = Number(readFileSync(ready, "utf8"));
    assert.ok(alive(sleeper));
    child.kill(signal);
    const [code, sig] = await ended;
    assert.ok(sig === signal || code === status, `${code} ${sig}`);
    assert.deepEqual(scratches(tmp), []);
    await until(() => !alive(sleeper), 5000);
  });
}

test("a process the check's program leaves holding its stdout: setup doesn't wait for it, and it doesn't outlive setup", async (t) => {
  const home = tempHome(t);
  const tmp = tempDir(t);
  const pidFile = join(tempDir(t), "pid");
  const f = setup(t, {}, home, { versionShell: `sleep 80 & echo $! > '${pidFile}'` });
  const started = Date.now();
  const r = init({ ...f, env: { ...f.env, TMPDIR: tmp } }, ["demo", "--repo", join(home, "repos/demo"), "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
  assert.ok(r.stdout.split("\n").includes(`check copilot: ${VERIFIED_COPILOT} (the verified version)`), r.stdout);
  await until(() => !alive(Number(readFileSync(pidFile, "utf8"))), 5000);
  assert.deepEqual(scratches(tmp), []);
});

test("with TMPDIR inside the plugin root, the helpers refuse, so they never reach a real copilot", (t) => {
  // A copilot further on the runner's PATH, as a real one would be: a tripwire.
  const real = tempDir(t);
  const tripped = join(tempDir(t), "tripped");
  tripwireCopilot(real, tripped);
  const inside = join(root, `.sf-tmpdir-${process.pid}`);
  mkdirSync(inside);
  t.after(() => rmSync(inside, { recursive: true, force: true }));
  const saved = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR };
  let e: Env | undefined;
  let refused: unknown;
  try {
    process.env.PATH = `${real}:${saved.PATH ?? "/usr/bin:/bin"}`;
    // The worker's PATH drops this folder, and so would drop a stand-in installed in it.
    process.env.TMPDIR = inside;
    e = setup(t);
  } catch (err) {
    refused = err;
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  if (e !== undefined) init(e, ["demo", "--repo", join(e.home, "repos/demo"), "--dry-run"]);
  assert.equal(existsSync(tripped), false, "a copilot other than the stand-in ran");
  assert.match(String(refused), /TMPDIR is under the plugin root/);
  assert.deepEqual(readdirSync(inside), []);
});

test("toolChecks: an old git, a missing git or claude, and an old node are said, and refuse nothing", async (t) => {
  const empty = tempDir(t);
  assert.deepEqual(await toolChecks({ PATH: empty }, "26.3.0"), [
    "check node: 26.3.0",
    "check git: missing",
    `check sandbox-exec: ${existsSync("/usr/bin/sandbox-exec") ? "present" : "missing"}`,
    "check claude: missing",
  ]);
  const bin = tempDir(t);
  writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'git version 2.39.5 (Apple Git-154)'\n");
  chmodSync(join(bin, "git"), 0o755);
  const lines = await toolChecks({ PATH: bin }, "26.2.9");
  assert.equal(lines[0], "check node: 26.2.9, older than 26.3");
  assert.equal(lines[1], "check git: 2.39.5, older than 2.40");
  assert.equal((await toolChecks({ PATH: bin }, "27.0.0"))[0], "check node: 27.0.0");
  writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'git version 2.40.0'\n");
  assert.equal((await toolChecks({ PATH: bin }, "26.3.0"))[1], "check git: 2.40.0");
});

test("VERIFIED_CLAUDE is the version docs/verified-cli.md's header names as verified", () => {
  const header = readFileSync(join(root, "docs/verified-cli.md"), "utf8").split("\n").slice(0, 4).join("\n");
  const named = /\*\*(\d+\.\d+\.\d+) is the verified version\*\* \(`VERIFIED_CLAUDE`\)/.exec(header)?.[1];
  assert.equal(named, VERIFIED_CLAUDE);
});

test("--scope writes scope: and its factory-changes entry", (t) => {
  const e = setup(t);
  const repo = join(e.home, "repos/mono");
  mkdirSync(join(repo, "services/api"), { recursive: true });
  e.git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "services/api/server.ts"), "export {};\n");
  e.git(repo, "add", "-A");
  e.git(repo, "commit", "-q", "-m", "first");
  const r = init(e, ["mono", "--repo", repo, "--scope", "services/api"]);
  assert.equal(r.status, 0, r.stderr);
  const ws = join(e.home, "factories/mono");
  const factoryMd = readFileSync(join(ws, "factory.md"), "utf8");
  assert.match(factoryMd, /^scope: services\/api\n```$/m);
  const get = runBin("factory-config", ["get", "scope", "--workspace", ws], { env: e.env, cwd: ws });
  assert.equal(get.status, 0, get.stderr);
  assert.equal(get.stdout, "services/api\n");
  const changes = readFileSync(join(ws, "factory-changes.md"), "utf8");
  assert.match(
    changes,
    new RegExp(
      "\n## \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d — scope named by the owner at setup\n" +
        "- what: scope: services/api\n- why: the owner named this folder of the repo at setup\n$",
    ),
  );
  assert.equal(e.git(ws, "status", "--porcelain"), "");

  // Without --scope, neither file names one.
  const plain = init(e, ["plain", "--repo", join(e.home, "repos/plain")]);
  assert.equal(plain.status, 0, plain.stderr);
  const pws = join(e.home, "factories/plain");
  assert.equal(factoryLines(readFileSync(join(pws, "factory.md"), "utf8")).has("scope"), false);
  assert.doesNotMatch(readFileSync(join(pws, "factory-changes.md"), "utf8"), /scope/);

  for (const bad of ["../x", "/abs", "~/x", "a/../b", "", " lead", "a\nb"]) {
    const u = init(e, ["other", "--repo", join(e.home, "repos/other"), "--scope", bad]);
    assert.equal(u.status, 64, `${JSON.stringify(bad)}: ${u.stderr}`);
  }
  assert.equal(existsSync(join(e.home, "factories/other")), false);
  assert.deepEqual(parseInitArgs(["demo", "--repo", "/r", "--scope", "apps/web"]), {
    project: "demo",
    repo: "/r",
    workspace: undefined,
    dryRun: false,
    gitInit: false,
    acceptFlagged: false,
    scope: "apps/web",
  });
  for (const alone of [["--check-login", "--scope", "x"], ["--git-preview", "/f", "--scope", "x"]]) {
    assert.throws(
      () => parseInitArgs(alone),
      (err: unknown) => err instanceof FactoryError && err.exitCode === 64,
    );
  }
});

test("repo-not-top names --scope and the command", (t) => {
  const e = setup(t);
  const top = join(e.home, "repos/mono");
  mkdirSync(join(top, "apps/web"), { recursive: true });
  e.git(top, "init", "-q", "-b", "main");
  writeFileSync(join(top, "apps/web/index.ts"), "export {};\n");
  e.git(top, "add", "-A");
  e.git(top, "commit", "-q", "-m", "first");
  const r = init(e, ["web", "--repo", join(top, "apps/web")]);
  assert.equal(r.status, 65, r.stderr);
  assert.ok(r.stderr.includes("--scope apps/web"), r.stderr);
  assert.ok(
    r.stderr.includes(
      `factory-init: repo-not-top: ${join(top, "apps/web")} is inside the git repo ${top}; ` +
        `give the repo's top folder, with this folder as its scope: factory-init web --repo ${top} --scope apps/web\n`,
    ),
    r.stderr,
  );
  assert.equal(existsSync(join(e.home, "factories")), false);

  // A path that needs quoting is printed as one shell word.
  const spaced = join(e.home, "repos/two words");
  mkdirSync(join(spaced, "my app"), { recursive: true });
  e.git(spaced, "init", "-q", "-b", "main");
  const q = init(e, ["app", "--repo", join(spaced, "my app")]);
  assert.equal(q.status, 65, q.stderr);
  assert.ok(q.stderr.includes(`factory-init app --repo '${spaced}' --scope 'my app'\n`), q.stderr);
});

test("makeOwned, which factory-init and migration 0003 share: a failed mkdir is mkdir-failed, a link the reader's code, an adopted folder set to 0700", (t) => {
  const dir = tempDir(t);
  const shut = join(dir, "shut");
  mkdirSync(shut, { mode: 0o500 });
  assert.throws(() => makeOwned(join(shut, "memory"), join(shut, "memory"), { code: "memory-unreadable" }), (e: unknown) => {
    assert.ok(e instanceof FactoryError);
    assert.equal(e.code, "mkdir-failed");
    assert.match(e.message, /\/shut\/memory: EACCES$/);
    return true;
  });
  chmodSync(shut, 0o700);
  const link = join(dir, "link");
  symlinkSync(dir, link);
  assert.throws(() => makeOwned(link, link, { code: "memory-unreadable" }), (e: unknown) => e instanceof FactoryError && e.code === "memory-unreadable" && e.exitCode === 65 && e.message.includes("is a link"));
  const kept = join(dir, "kept");
  mkdirSync(kept, { mode: 0o755 });
  chmodSync(kept, 0o755);
  makeOwned(kept, kept, { code: "memory-unreadable" });
  assert.equal(statSync(kept).mode & 0o777, 0o755);
  makeOwned(kept, kept, { code: "memory-unreadable", adopt: true });
  assert.equal(statSync(kept).mode & 0o777, 0o700);
});
