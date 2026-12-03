import { createHash } from "node:crypto";
import { closeSync, constants, openSync, writeSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkRegistered, useRecordedRepo } from "../config/repo-record.ts";
import {
  approvalList,
  DEPLOY_APPROVAL,
  isMinutes,
  isReservedMainBranch,
  loadConfig,
  PROJECT_NAME,
  profileOnlyProblem,
  reservedMainBranchMessage,
} from "../config/resolve.ts";
import type { Effective } from "../config/resolve.ts";
import { FactoryError } from "../lib/errors.ts";
import { isWithin, layout } from "../lib/paths.ts";
import { gitFailed, pinnedGit } from "../lib/pinned-git.ts";
import { runCappedToFile } from "../lib/proc.ts";
import type { RunResult } from "../lib/proc.ts";
import { refuseLiveRuns } from "../run/control.ts";
import { withLock } from "../run/lock.ts";
import { checkUpgradeState } from "../upgrade/state.ts";

/*
 * `factory-deploy`: runs the local deploy commands the owner approved, and nothing else. The commands
 * are the first fenced `sh` block under `## Local deploy` in the product repo's `CLAUDE.md`, as the
 * main branch's commit holds it, read from git's objects, never the work tree; the owner approves
 * that block by its exact text and its repo, as `<repo path>:<sha256>` on `deploy.local.approved`,
 * which only their profile sets, the path being the repo the workspace recorded (`factory.repo`,
 * which the coordinator can't edit), never `factory.md`'s project, which it can (ruling S20). A block
 * with any other text, a block of another repo's, or a block in any other place runs nothing, and the
 * tool takes no argument but `--workspace`, so nothing typed reaches the shell. It runs product code on the owner's Mac by design, at the owner's approval of exactly that
 * code; what to deploy and when is final-and-merge.md's.
 */

export const USAGE = "usage: factory-deploy [--workspace <dir>]";

export interface DeployArgs {
  /** Absolute; the current folder when not given. */
  workspace: string;
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/**
 * `--workspace`, made absolute against `cwd`, and nothing else: a positional or any other option
 * throws `usage` (exit 64), before anything else runs.
 */
export function parseDeployArgs(argv: string[], cwd: string = process.cwd()): DeployArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { workspace: { type: "string" } },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const [extra] = parsed.positionals;
  if (extra !== undefined) throw usage(`unexpected argument: ${extra}`);
  const { workspace } = parsed.values;
  if (workspace === "") throw usage("--workspace is empty");
  return { workspace: resolve(cwd, workspace ?? ".") };
}

function setting(c: Effective, key: string): string {
  const value = c.values.get(key)?.value;
  if (value === undefined || value === "") throw refuse("bad-config", `${key} is not set`);
  return value;
}

/** The heading the block sits under, as a whole line. */
const HEADING = /^## Local deploy[ \t]*\r?$/;
/** A heading that ends the section: one of level 1 or 2. */
const SECTION_END = /^#{1,2}[ \t]/;
const SH_OPEN = /^```sh[ \t]*\r?$/;
const FENCE = /^```/;
const FENCE_CLOSE = /^```[ \t]*\r?$/;

/**
 * The first fenced `sh` block in the `## Local deploy` section of `md` (from that heading, outside
 * any fenced block, to the next heading of level 1 or 2): its exact text, the lines between its
 * fences each with its `\n`, which is what the owner approves, and those lines. Undefined when there
 * is no such section, no such block in it, or the block is never closed.
 */
export function localDeployBlock(md: string): { text: string; lines: string[] } | undefined {
  const lines = md.split("\n");
  let inSection = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (inSection && SH_OPEN.test(line)) {
      const body: string[] = [];
      for (let k = i + 1; k < lines.length; k++) {
        const inner = lines[k] ?? "";
        if (FENCE_CLOSE.test(inner)) return { text: body.map((l) => `${l}\n`).join(""), lines: body };
        body.push(inner);
      }
      return undefined;
    }
    if (FENCE.test(line)) {
      // Another fenced block: nothing in it is a heading, and the section goes on after it.
      let k = i + 1;
      while (k < lines.length && !FENCE_CLOSE.test(lines[k] ?? "")) k++;
      i = k;
      continue;
    }
    if (inSection && SECTION_END.test(line)) return undefined;
    if (HEADING.test(line)) inSection = true;
  }
  return undefined;
}

/**
 * A line that can't show as it runs, or as what runs: a character outside tab and printable ASCII
 * (an allow-list, so no control character can redraw what a terminal shows, and no space the shell
 * doesn't split on, invisible character or look-alike can hide or mimic a word), a trailing `\`, or a
 * here-document's `<<`. Each line runs as its own `/bin/sh -c`, so a line never continues onto the
 * next, and the lines after a `<<` or a `\` would run as commands of their own. The owner approves
 * the block as they see it, so it must run as they read it.
 */
function unreadable(line: string): string | undefined {
  if (/[^\t\x20-\x7e]/.test(line)) return "a character other than a tab or printable ASCII";
  if (line.endsWith("\\")) return "a trailing \\, but each line runs on its own";
  if (line.includes("<<")) return "a here-document's <<, but each line runs on its own";
  return undefined;
}

/**
 * The variables no deploy line gets: the factory's own (git's, the run marker and the plugin's), and
 * exported shell functions (`BASH_FUNC_<name>%%`), which could stand in for any command a line names.
 */
const FACTORY_VARS = /^(?:GIT_|FACTORY_|CLAUDE_PLUGIN_|BASH_FUNC_)/;

/**
 * The environment a deploy line gets: the owner's, as the tool was given it, less the factory's own
 * variables and exported functions (`FACTORY_VARS`), and with no `PATH` entry in the plugin's folder, so no line runs a
 * factory tool by its bare name.
 */
export function deployEnv(env: NodeJS.ProcessEnv, pluginRoot: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) if (!FACTORY_VARS.test(key)) out[key] = value;
  if (out.PATH !== undefined) {
    out.PATH = out.PATH.split(":")
      .filter((entry) => !(isAbsolute(entry) && isWithin(entry, pluginRoot)))
      .join(":");
  }
  return out;
}

/** `<YYYYMMDD-HHMM>` of `d`, in local time. */
function stamp(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
}

/** A cap as a message says it: whole minutes as `min`, anything else in seconds. */
function capText(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000} s`;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** A line's cap when `deploy.timeout-minutes` isn't set. */
const DEFAULT_TIMEOUT_MINUTES = 10;

export interface DeployOptions {
  /** How long to wait for a held `runs/.lock` (`withLock`'s default when not given). */
  lockWaitMs?: number;
  /** Each line's cap, over `deploy.timeout-minutes`. */
  lineTimeoutMs?: number;
  /** Takes each line's result as it ends, `line <n>: exit 0, <s> s`; stdout by default. */
  say?: (line: string) => void;
}

/**
 * Runs the main branch's approved local deploy block, line by line, and returns the summary line to
 * print, `deployed <main-branch> at <sha7>: <k> line(s), output in runs/deploy-<stamp>.log`. Before
 * any git runs, the workspace must be one `factory-init` made, as `loadConfig` resolved it
 * (`checkRegistered`), at the plugin's migrations (`checkUpgradeState`), the merge gate must be the
 * coordinator's, `deploy.local.approved` must come from the owner's profile alone, and
 * `deploy.timeout-minutes` must be 1 to 999; then the repo must be the one it recorded, whose
 * recorded path is the one git is run in (`useRecordedRepo`), with the pins of `pinnedGit`.
 *
 * Refuses (65), running nothing: `workspace-unregistered`, `upgrade-pending`, `workspace-newer`,
 * `repo-unrecorded` and `repo-mismatch` as those do; `gate-owner` unless `gates.merge` is
 * `coordinator` (below it, a deploy is the owner's); `bad-config` for a project that isn't a
 * project's name, a `main-branch` naming a factory branch or that isn't a branch of the repo, a bad cap, an approval list not
 * of its form, or one set anywhere but the owner's profile (`approval-outside-profile`). Then,
 * holding the runs' lock (`lock-busy`, 75, when it stays held) until the last line ends, in this
 * order: `run-live`; `not-on-main` when the main checkout isn't on the main branch; `checkout-dirty`
 * when it has anything uncommitted, untracked files included; `no-local-deploy` when the main
 * branch's commit has no `CLAUDE.md` file (a link is none), or it has no block (`localDeployBlock`),
 * or the block has no command; `deploy-unreadable` when a line of the block can't run as it reads
 * (`unreadable`); and `deploy-unapproved` when `<recorded repo>:<sha256 of the block's text>`
 * isn't on `deploy.local.approved`, printing the block and the approval it would need; and
 * `deploy-log` when the log can't be opened, a link at its name included.
 *
 * Each line that isn't blank or a `#` comment then runs, in order, as `/bin/sh -c <line>`, in the
 * main checkout, with `deployEnv`, no stdin, no terminal, in a process group of its own, which is
 * killed when the line ends (a server starts itself detached), and its output appended to
 * `runs/deploy-<stamp>.log`, never printed. Lines are numbered as the block shows them, from 1. A
 * line that exits non-zero, or is killed, stops the deploy as `deploy-failed` (exit 1); one past its
 * cap is stopped, with its group, as `deploy-timeout` (exit 1). A git failure is `git-failed` (70).
 */
export function deploy(args: DeployArgs, env: NodeJS.ProcessEnv = process.env, o: DeployOptions = {}): string {
  const say = o.say ?? ((line: string): void => void process.stdout.write(`${line}\n`));
  const l = layout(env);
  const loaded = loadConfig(args.workspace, l);
  checkRegistered(loaded.workspace, l);
  // It runs product code: never from a workspace that needs an upgrade or is newer than this plugin.
  checkUpgradeState(loaded.workspace, l.pluginRoot);
  const project = setting(loaded, "project");
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `not a project name: ${project}`);
  const main = setting(loaded, "main-branch");
  if (isReservedMainBranch(main)) throw refuse("bad-config", reservedMainBranchMessage(main));
  // A deploy follows the merge gate: below the coordinator's, it is the owner's, whatever is typed.
  const gate = loaded.values.get("gates.merge");
  if (gate?.value !== "coordinator") {
    const at = gate === undefined ? "is unset" : `is ${gate.value} (${gate.source})`;
    throw refuse("gate-owner", `gates.merge ${at}: the local deploy goes to the owner with the landing`);
  }
  // The owner's own approvals, from their profile alone; a line elsewhere is named by its layer.
  const approved = loaded.values.get("deploy.local.approved");
  if (profileOnlyProblem(loaded, "deploy.local.approved") !== undefined) {
    const why = "is honoured only from the owner's profile, ~/.config/software-factory/profile.md: the owner adds it there";
    throw refuse("bad-config", `approval-outside-profile: deploy.local.approved (${approved?.source ?? ""}) ${why}`);
  }
  const approvals = approvalList(approved?.value ?? "");
  if (!approvals.every((a) => DEPLOY_APPROVAL.test(a))) {
    throw refuse("bad-config", "deploy.local.approved holds an entry that isn't <repo path>:<sha256>");
  }
  const cap = loaded.values.get("deploy.timeout-minutes")?.value ?? String(DEFAULT_TIMEOUT_MINUTES);
  if (!isMinutes(cap)) throw refuse("bad-config", `deploy.timeout-minutes is ${cap}, not 1 to 999`);
  const timeoutMs = o.lineTimeoutMs ?? Number(cap) * 60_000;
  // From here on, the recorded repo's path, never factory.md's string.
  const { c, repo } = useRecordedRepo(loaded, setting(loaded, "repo"), env);
  const g = pinnedGit(repo, env);
  const read = (gitArgs: string[]): RunResult => g.read(repo, gitArgs);
  // A read of the repo's objects: never a replacement object, never a fetch from a promisor remote.
  const readObjects = (gitArgs: string[]): RunResult =>
    g.run(repo, ["--no-replace-objects", "--no-optional-locks", ...gitArgs], { env: { GIT_NO_LAZY_FETCH: "1" } });
  const mainRef = `refs/heads/${main}`;
  const hasMain = read(["show-ref", "--verify", "--quiet", mainRef]);
  if (hasMain.status === 1) throw refuse("bad-config", `main-branch ${main} is not a branch of the repo`);
  if (hasMain.status !== 0) throw gitFailed("git can't read the main branch", hasMain);

  return withLock(
    join(c.workspace, "runs"),
    () => {
      refuseLiveRuns(c.workspace, project, "deploy");
      const head = read(["symbolic-ref", "--quiet", "HEAD"]);
      if (head.status !== 0 && head.status !== 1) throw gitFailed("git can't read the main checkout's HEAD", head);
      if (head.status === 1 || head.stdout.trim() !== mainRef) {
        throw refuse("not-on-main", `the main checkout at ${repo} isn't on ${main}: the owner switches it back`);
      }
      const status = read(["status", "--porcelain", "--untracked-files=normal"]);
      if (status.status !== 0) throw gitFailed("git status failed in the main checkout", status);
      if (status.stdout !== "") {
        const why = "has uncommitted changes: the owner commits or removes them";
        throw refuse("checkout-dirty", `the main checkout at ${repo} ${why}`);
      }
      const tip = read(["rev-parse", "--verify", "--end-of-options", `${mainRef}^{commit}`]);
      if (tip.status !== 0) throw gitFailed(`git can't read ${main}`, tip);
      // The commit read once, by its sha: the block read is the one the checkout holds.
      const sha = tip.stdout.trim();
      const at = `${main}'s ${sha.slice(0, 7)}`;
      const none = (why: string): FactoryError =>
        refuse("no-local-deploy", `CLAUDE.md at ${at} ${why}: a plan task writes the ## Local deploy section`);

      // CLAUDE.md as the commit holds it: a file, never a link, read by its blob's id.
      const entry = readObjects(["ls-tree", "--full-tree", "-z", "--end-of-options", sha, "--", "CLAUDE.md"]);
      if (entry.status !== 0) throw gitFailed(`git can't list ${at}`, entry);
      const listed = /^(100644|100755) blob ([0-9a-f]{40,64})\tCLAUDE\.md\0$/.exec(entry.stdout);
      if (listed === null) throw none("isn't there as a file");
      const blob = readObjects(["cat-file", "blob", listed[2] ?? ""]);
      if (blob.status !== 0) throw gitFailed(`git can't read CLAUDE.md at ${at}`, blob);
      const block = localDeployBlock(blob.stdout);
      if (block === undefined) throw none("has no ```sh block under ## Local deploy");
      for (const [k, line] of block.lines.entries()) {
        const what = unreadable(line);
        if (what === undefined) continue;
        const why = `has ${what}, on line ${k + 1}: it can't run as it reads`;
        throw refuse("deploy-unreadable", `the ## Local deploy block in CLAUDE.md at ${at} ${why}; a task changes it`);
      }
      const commands = block.lines
        .map((line, k) => ({ n: k + 1, line }))
        .filter(({ line }) => line.trim() !== "" && !line.trimStart().startsWith("#"));
      if (commands.length === 0) throw none("has no command in its ## Local deploy block");
      // Keyed on the recorded repo's path, never on factory.md's project, which the coordinator edits.
      const approval = `${repo}:${createHash("sha256").update(block.text).digest("hex")}`;
      if (!approvals.includes(approval)) {
        const why =
          `isn't approved for the repo ${repo}. These are the lines that would run, each as a separate ` +
          "/bin/sh -c, in order (a line's number counts from 1 at the block's first line, " +
          "blank and # lines included); " +
          `the owner approves exactly them by adding ${approval} to deploy.local.approved in their profile, ` +
          "~/.config/software-factory/profile.md";
        const shown = `\`\`\`sh\n${block.text}\`\`\``;
        throw refuse("deploy-unapproved", `the ## Local deploy block in CLAUDE.md at ${at} ${why}:\n${shown}`);
      }

      const lineEnv = deployEnv(env, l.pluginRoot);
      const logName = `deploy-${stamp(new Date())}.log`;
      const logRel = `runs/${logName}`;
      // Appended to, never followed through a link: two deploys in one minute share the file.
      let fd: number;
      try {
        fd = openSync(
          join(c.workspace, "runs", logName),
          constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
          0o600,
        );
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? "an error";
        const why = `can't be opened (${code}; a link there is never followed): nothing ran`;
        throw refuse("deploy-log", `the deploy's log, ${logRel}, ${why}`);
      }
      try {
        writeSync(fd, `# factory-deploy ${new Date().toISOString()} ${main} at ${sha.slice(0, 7)}\n`);
        for (const { n, line } of commands) {
          writeSync(fd, `## line ${n}\n`);
          const started = Date.now();
          const ran = runCappedToFile("/bin/sh", ["-c", line], { env: lineEnv, cwd: repo, timeoutMs, fd });
          const took = Date.now() - started;
          const after = `the lines after it didn't run; output in ${logRel}`;
          if (ran.timedOut) {
            writeSync(fd, `## line ${n}: stopped at its cap, after ${seconds(took)}\n`);
            const why = `line ${n} passed its cap of ${capText(timeoutMs)} and was stopped: ${after}`;
            throw new FactoryError("deploy-timeout", why, 1);
          }
          writeSync(fd, `## line ${n}: exit ${ran.status ?? "none"}, ${seconds(took)}\n`);
          if (ran.status !== 0) {
            const how = ran.status === null ? "was killed or didn't start" : `exited ${ran.status}`;
            throw new FactoryError("deploy-failed", `line ${n} ${how} after ${seconds(took)}: ${after}`, 1);
          }
          say(`line ${n}: exit 0, ${seconds(took)}`);
        }
      } finally {
        closeSync(fd);
      }
      return `deployed ${main} at ${sha.slice(0, 7)}: ${commands.length} line(s), output in ${logRel}`;
    },
    o.lockWaitMs,
  );
}

/** Exits 0 once every line ran; 1 when a line failed or passed its cap; 64, 65, 70 and 75 as the other tools. */
export function main(argv: string[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): number {
  let args: DeployArgs;
  try {
    args = parseDeployArgs(argv, cwd);
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-deploy: ${e.message}\n${USAGE}\n`);
    return e.exitCode;
  }
  try {
    process.stdout.write(`${deploy(args, env)}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof FactoryError)) throw e;
    process.stderr.write(`factory-deploy: ${e.code}: ${e.message}\n`);
    return e.exitCode;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
