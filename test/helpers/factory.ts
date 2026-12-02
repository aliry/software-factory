import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import type { TestContext } from "node:test";
import { copilotTokenFile } from "../../src/engines/copilot.ts";
import { canonicalLoose, layout } from "../../src/lib/paths.ts";
import { run, runOk } from "../../src/lib/proc.ts";
import { factoryRun } from "../../src/run/main.ts";
import type { RunIo } from "../../src/run/main.ts";
import { readRun, writeStatus } from "../../src/run/status.ts";
import type { RunRecord } from "../../src/run/status.ts";
import { recordRepo } from "../../src/config/repo-record.ts";
import { currentFactoryVersion, writeFactoryVersion } from "../../src/upgrade/state.ts";
import { installFakeClaude } from "./fake-claude.ts";
import type { FakeBehavior, FakeRecord } from "./fake-claude.ts";
import { gitEnv, tempHome, tempRepo } from "./tmp.ts";

/* A test factory: a temp HOME, a product repo and a workspace, and `factoryRun` run in this process. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Writes the workspace's `factory-version` as this plugin's `factory-init` would: current, with
 * every migration the plugin has, so no test workspace is refused as `upgrade-pending`.
 */
export function writeCurrentVersion(workspace: string): void {
  writeFactoryVersion(workspace, currentFactoryVersion(root));
}

/**
 * Makes the workspace a git repo of its own that records `repo` as its product repo
 * (`factory.repo` in its `.git/config`), as `factory-init` does: every tool that runs git in the repo
 * refuses a workspace that doesn't (ruling S11).
 */
export function recordWorkspaceRepo(workspace: string, repo: string, env: NodeJS.ProcessEnv): void {
  runOk("git", ["init", "-q", "-b", "main", workspace], { env });
  recordRepo(workspace, repo, env);
}

/**
 * Lists the workspace in the temp HOME's list of workspaces, `~/.config/software-factory/workspaces`,
 * as `factory-init` does, mode 0600: the tools refuse a workspace that isn't listed (ruling S13).
 */
export function registerWorkspace(workspace: string, home: string): void {
  const list = layout({ HOME: home }).workspacesFile;
  mkdirSync(dirname(list), { recursive: true });
  appendFileSync(list, `${canonicalLoose(workspace)}\n`, { mode: 0o600 });
  chmodSync(list, 0o600);
}

/**
 * A bare repo's files planted in `dir`, as plain files the coordinator could write in its
 * workspace: `repo`'s objects (by alternates), its `main` as `main`, a work tree beside them, and a
 * `core.fsmonitor` that touches `marker`, which git runs at its first read of the index there. Returns
 * a check that git, run there directly, does run it, and leaves no marker behind.
 */
export function plantRepo(dir: string, repo: string, marker: string, env: NodeJS.ProcessEnv): () => void {
  const head = runOk("git", ["-C", repo, "rev-parse", "main"], { env }).stdout.trim();
  mkdirSync(join(dir, "objects/info"), { recursive: true });
  mkdirSync(join(dir, "refs/heads"), { recursive: true });
  mkdirSync(join(dir, "work"));
  writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(dir, "refs/heads/main"), `${head}\n`);
  writeFileSync(join(dir, "objects/info/alternates"), `${join(repo, ".git/objects")}\n`);
  const monitor = join(dir, "monitor.sh");
  writeFileSync(monitor, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  const core = [`worktree = ${join(dir, "work")}`, `fsmonitor = ${monitor}`];
  writeFileSync(join(dir, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\t${core.join("\n\t")}\n`);
  return () => {
    run("git", ["-C", dir, "status", "--porcelain"], { env });
    assert.equal(existsSync(marker), true, "the planted repo's fsmonitor didn't run under git status");
    rmSync(marker);
  };
}

/** A fine-grained token's form, and nobody's token. */
export const SYNTHETIC_TOKEN = "github_pat_" + "0".repeat(40);

/** Writes the workers' Copilot token file under `home` holding `text`, with `mode`; returns its path. */
export function writeToken(home: string, text = `${SYNTHETIC_TOKEN}\n`, mode = 0o600): string {
  const file = copilotTokenFile(layout({ HOME: home }));
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, text, { mode });
  chmodSync(file, mode);
  return file;
}

/** The test factory's project, named after this process so its run markers are no other process's. */
export const PROJECT = `demo-${process.pid}`;

export const BUILDER_ROLE =
  "---\nname: builder\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou build one task.\n";
export const VERIFIER_ROLE =
  "---\nname: verifier\nkind: reviewer\nclearance: hidden\ncommits: false\n---\n\nYou verify.\n";
/** A custom role of kind builder, whose name isn't one of the plugin's builders. */
export const IOS_BUILDER_ROLE =
  "---\nname: ios-builder\nkind: builder\nclearance: open\ncommits: true\n---\n\nYou build one iOS task.\n";

export interface Factory {
  home: string;
  repo: string;
  workspace: string;
  brief: string;
  /** The stand-in `claude`'s folder, first on `env`'s PATH. */
  bin: string;
  /** The environment the runner gets: the test's, a temp HOME, the fake first on PATH, and a secret. */
  env: NodeJS.ProcessEnv;
  git: (...args: string[]) => string;
  /** Where run `id`'s clone goes. */
  clone: (id: string) => string;
  worktreesRoot: string;
}

/**
 * A temp HOME, a product repo (on main, with one commit), and a workspace at
 * `~/factories/demo` holding a minimal `factory.md`, a current `factory-version`, the ledger, a
 * brief, and the test roles `builder` (open, commits) and `verifier` (hidden, no commits). `lines`
 * go in the factory block.
 */
export function factory(
  t: TestContext,
  b: FakeBehavior = {},
  o: { lines?: string[]; repo?: string; homeName?: string } = {},
): Factory {
  const home = tempHome(t, o.homeName);
  const repo = o.repo ?? tempRepo(t, home);
  const workspace = join(home, "factories/demo");
  mkdirSync(join(workspace, "ledger"), { recursive: true });
  mkdirSync(join(workspace, "roles"));
  mkdirSync(join(workspace, "briefs"));
  const block = [`project: ${PROJECT}`, `repo: ${repo}`, ...(o.lines ?? [])].join("\n");
  writeFileSync(join(workspace, "factory.md"), `# Demo\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  writeFileSync(join(workspace, "ledger/progress.md"), "# Progress\n");
  writeCurrentVersion(workspace);
  recordWorkspaceRepo(workspace, repo, gitEnv(home));
  registerWorkspace(workspace, home);
  writeFileSync(join(workspace, "roles/builder.md"), BUILDER_ROLE);
  writeFileSync(join(workspace, "roles/verifier.md"), VERIFIER_ROLE);
  const brief = join(workspace, "briefs/t1.md");
  writeFileSync(brief, "# Task 1\n\nAdd a synthetic greeting.\n");
  const bin = installFakeClaude(t, b);
  const env = { ...gitEnv(home), PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, SECRET_TOKEN: "synthetic" };
  const git = (...args: string[]): string => runOk("git", ["-C", repo, ...args], { env: gitEnv(home) }).stdout.trim();
  const worktreesRoot = join(home, ".factory-worktrees");
  const clone = (id: string): string => join(worktreesRoot, PROJECT, id);
  return { home, repo, workspace, brief, bin, env, git, clone, worktreesRoot };
}

export interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

export function sink(): { stream: Writable; text: () => string } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done): void {
      chunks.push(Buffer.from(chunk));
      done();
    },
  });
  return { stream, text: () => Buffer.concat(chunks).toString("utf8") };
}

/**
 * `factoryRun` in this process, from the workspace, with `role --brief <brief> --base main` and
 * `extra`, and `io` over the test's (`minuteMs`, say).
 */
export async function runIn(f: Factory, role: string, extra: string[] = [], io: Partial<RunIo> = {}): Promise<Ran> {
  const out = sink();
  const err = sink();
  const argv = [role, "--brief", f.brief, "--base", "main", ...extra];
  const code = await factoryRun(argv, { env: f.env, cwd: f.workspace, stdout: out.stream, stderr: err.stream, ...io });
  return { code, stdout: out.text(), stderr: err.text() };
}

export const runDir = (f: Factory, id: string): string => join(f.workspace, "runs", id);
export const record = (f: Factory, id: string): RunRecord => readRun(runDir(f, id));

/** Writes a live run record `id` of `role` (this process its runner), with `more` over it. */
export function liveRecord(f: Factory, id: string, role: string, more: Partial<RunRecord> = {}): void {
  const dir = runDir(f, id);
  mkdirSync(dir, { recursive: true });
  writeStatus(dir, {
    id,
    role,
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
    ...more,
  });
}
export const fakeRecord = (f: Factory, id: string): FakeRecord =>
  JSON.parse(readFileSync(join(runDir(f, id), "output/fake-record.json"), "utf8")) as FakeRecord;
export const hasRef = (f: Factory, ref: string): boolean =>
  run("git", ["-C", f.repo, "show-ref", "--verify", "--quiet", ref], { env: gitEnv(f.home) }).status === 0;

export function lastLine(text: string): string {
  return text.trimEnd().split("\n").at(-1) ?? "";
}

/** Nothing of a run was made: no `runs/`, no clone folder, no branch. */
export function assertNothingCreated(f: Factory): void {
  assert.equal(existsSync(join(f.workspace, "runs")), false, "runs/ was made");
  assert.equal(existsSync(f.worktreesRoot), false, "the worktrees root was made");
  assert.equal(f.git("for-each-ref", "--format=%(refname)", "refs/heads/factory", "refs/heads/spike"), "");
}

/** Waits until `cond` holds, checking every 50 ms, for at most `ms`. */
export async function until(cond: () => boolean, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await sleep(50);
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

