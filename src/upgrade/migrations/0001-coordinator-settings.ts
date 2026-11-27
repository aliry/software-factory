import { spawnSync } from "node:child_process";
import { appendFileSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseFactoryBlock } from "../../config/parse.ts";
import {
  checkRecordedProject,
  checkRecordedRepo,
  checkRegistered,
  recordedRepo,
  recordProject,
  recordRepo,
} from "../../config/repo-record.ts";
import { LEVEL_ALIASES, PROJECT_NAME } from "../../config/resolve.ts";
import {
  checkIntegrationSlot,
  coordinatorDeny,
  coordinatorRules,
  mergeSettings,
  repoCommonDir,
} from "../../init/permissions.ts";
import { render, tooWide, widthOf } from "../../init/plan.ts";
import { FactoryError } from "../../lib/errors.ts";
import { canonicalLoose, repoPlacement } from "../../lib/paths.ts";
import { runOk } from "../../lib/proc.ts";
import { ownerGitEnv } from "../../run/clone.ts";
import { runFolders } from "../../run/status.ts";
import type { Change, Migration, UpgradeContext } from "../migration.ts";
import { readFactoryVersion, writeFactoryVersion } from "../state.ts";

/*
 * 0001 brings a workspace made by 0.1.0 (or by any build before 0.2.0) to 0.2.0 (spec 3.8). Each
 * step acts on what the files hold, so it is safe to run on any earlier workspace, and a second
 * run finds nothing to do. It never writes into the product repo: it reads `CLAUDE.md` there, for
 * a repo note, and records the repo's path in the workspace's own `.git/config`.
 */

/** `metrics.md`'s table header in 0.1.0 (`references/ledger.md`). */
export const METRICS_HEADER_0_1 =
  "| milestone | satisfaction | findings by reviewer and severity | fix rounds per task (avg/max) | parked at cap | escaped bugs | runs by role | limit stops | date |";
/** `metrics.md`'s table header from 0.2.0 (R86): a light-lane row puts its work's slug in the first column. */
export const METRICS_HEADER =
  "| milestone or work | satisfaction | findings by reviewer and severity | fix rounds per task (avg/max) | parked at cap | escaped bugs | runs by role | limit stops | worker time | date |";
const METRICS_SEPARATOR = `|${"---|".repeat(10)}`;
/** A Markdown table's separator line, of any width. */
const SEPARATOR = /^\|(?:\s*:?-+:?\s*\|)+\s*$/;

/** 0.1.0's `templates/workspace/metrics.md`, which has no placeholder (`test/templates.test.ts` holds it to the fixture). */
export const METRICS_0_1 =
  "# Metrics\n\nThe numbers of each milestone. The entry format is in the coordinator skill's `references/ledger.md`.\n";

/**
 * The lines 0.2.0's workspace `.gitignore` adds to 0.1.0's, each with its comment, in the
 * template's order: a 0.1.0 copy with these appended is the template, byte for byte.
 */
const IGNORED: readonly { line: string; comment: string }[] = [
  { line: ".cache/", comment: "# The guard's cache: each filed report's runs that its run's base holds." },
  {
    line: "coordinator.lease*",
    comment: "# The live coordinator session (factory-briefing --hook takes it), and its temp file while it is written.",
  },
  {
    line: "runs/.lock*",
    comment: "# The runs' lock, which a run and factory-upgrade hold, and its temp files while a runner takes it.",
  },
  {
    line: "runs/deploy-*.log",
    comment: "# The local deploys' output (factory-deploy): what the product's own commands printed.",
  },
];

const SETTINGS = ".claude/settings.json";
const GITIGNORE = ".gitignore";
const METRICS = "metrics.md";
const FACTORY_MD = "factory.md";
const CHANGES = "factory-changes.md";
const VERSION = "factory-version";

function refuse(code: string, message: string): FactoryError {
  return new FactoryError(code, message, 65);
}

/** The file's text, or undefined when there is none. */
function textOf(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/** `line` without the `\r` of a CRLF end, and that end. */
function splitEnd(line: string): [string, string] {
  return line.endsWith("\r") ? [line.slice(0, -1), "\r"] : [line, ""];
}

function setting(u: UpgradeContext, key: string): string {
  const value = u.c.values.get(key)?.value ?? "";
  if (value === "") throw refuse("bad-config", `${key} is not set in factory.md`);
  return value;
}

/**
 * The product repo 0001 works with, and whether the workspace records it yet. A recorded repo
 * must be the one `factory.md` names (`checkRecordedRepo`). One not recorded yet is `factory.md`'s,
 * in its real path's on-disk case, which the dry run names before it is recorded (ruling S11), and
 * the real run prints once it is. Before any git runs in it, and before it is recorded, it must be
 * an absolute path (`bad-config`), in none of the folders the factory keeps for itself
 * (`repo-placement`: the coordinator or a worker could have planted it there), not too wide for
 * workers to be given (`repo-too-wide`, as setup checks it: ruling S16), and a git work tree, judged
 * from its `.git` alone, with no program run in it (`repo-not-git`).
 */
function productRepo(u: UpgradeContext): { repo: string; recorded: boolean } {
  const named = setting(u, "repo");
  if (recordedRepo(u.workspace, u.env) !== undefined) {
    return { repo: checkRecordedRepo(u.workspace, named, u.env), recorded: true };
  }
  if (!isAbsolute(named)) throw refuse("bad-config", `factory.md's repo, ${named}, isn't an absolute path`);
  const repo = canonicalLoose(named);
  const placed = repoPlacement(repo, { ...u.l, workspace: u.workspace });
  if (placed !== undefined) {
    const why = `factory.md's repo, ${repo}, is in ${placed}: it can't be this factory's product repo`;
    throw refuse("repo-placement", why);
  }
  const wide = widthOf(repo, u.l, u.c, u.workspace);
  if (wide !== undefined) throw tooWide(repo, wide);
  if (!isWorkTree(repo)) {
    const why = `factory.md's repo, ${repo}, isn't a git work tree: it can't be recorded as this factory's repo`;
    throw refuse("repo-not-git", why);
  }
  return { repo, recorded: false };
}

/**
 * The project's name 0001 builds the integration worktree's path and rules from, and whether the
 * workspace records it yet. `factory.md`, which the coordinator edits, must name a project's name
 * (`bad-config`), and the one the workspace recorded when it recorded one (`project-mismatch`,
 * ruling S19): a re-run of 0001 never writes rules for a folder `factory.md` names by then. A workspace
 * that records its repo but not its project is refused (`project-unrecorded`): `factory.md`'s name is
 * trusted only when neither is recorded yet.
 */
function projectName(u: UpgradeContext): { project: string; recorded: boolean } {
  const project = setting(u, "project");
  if (!PROJECT_NAME.test(project)) throw refuse("bad-config", `factory.md's project, ${project}, isn't a project name`);
  const recorded = checkRecordedProject(u.workspace, project, u.env) !== undefined;
  // `factory.md`'s name is taken as the project's only on a true first run, when the workspace records
  // neither key. A recorded repo with no recorded project means `factory.md` could have been edited
  // since the workspace was made, and nothing the coordinator can't edit says what it was.
  if (!recorded && recordedRepo(u.workspace, u.env) !== undefined) {
    throw refuse(
      "project-unrecorded",
      `the workspace records its repo but not its project (factory.project in its .git/config), and ` +
        `factory.md, which the coordinator edits, says ${project}: if that is this project, the owner records it ` +
        `with git -C ${u.workspace} config factory.project ${project}, then runs factory-upgrade again`,
    );
  }
  return { project, recorded };
}

/**
 * True when `repo` holds a `.git` folder, or a `.git` file whose `gitdir:` line names an existing
 * folder (a linked worktree's or a submodule's). It reads the files only: no git runs in `repo`.
 */
function isWorkTree(repo: string): boolean {
  const dotGit = join(repo, ".git");
  const st = lstatSync(dotGit, { throwIfNoEntry: false });
  if (st?.isDirectory()) return true;
  if (st?.isFile() !== true || st.size > 4096) return false;
  const gitdir = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(dotGit, "utf8"))?.[1];
  return gitdir !== undefined && statSync(resolve(repo, gitdir), { throwIfNoEntry: false })?.isDirectory() === true;
}

/** The workspace's settings with the coordinator's rules merged in (R63), as `factory-init` merges them. */
function mergedSettings(u: UpgradeContext, repo: string, project: string): { text: string; changed: boolean } {
  const integration = join(u.l.worktreesRoot, project, "integration");
  const common = repoCommonDir(repo, u.env);
  const p = { workspace: u.workspace, repo, integration, common, hooks: join(common, "hooks") };
  checkIntegrationSlot(p);
  const existing = textOf(join(u.workspace, SETTINGS)) ?? "{}";
  const { settings, changed } = mergeSettings(existing, coordinatorRules(p), [p.integration], coordinatorDeny(p));
  return { text: `${JSON.stringify(settings, null, 2)}\n`, changed };
}

/** `.gitignore` with each of `IGNORED` it lacks appended, with its comment; undefined when it lacks none. */
function ignoredAdded(text: string): string | undefined {
  const have = new Set(text.split("\n").map((line) => splitEnd(line)[0].trim()));
  const missing = IGNORED.filter((i) => !have.has(i.line));
  if (missing.length === 0) return undefined;
  let out = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  for (const i of missing) out += `${out === "" ? "" : "\n"}${i.comment}\n${i.line}\n`;
  return out;
}

/** The pathspecs of what `IGNORED` ignores, at the workspace's top, as `git rm --cached` takes them. */
const IGNORED_PATHSPECS = [".cache", ":(glob)coordinator.lease*", ":(glob)runs/.lock*", ":(glob)runs/deploy-*.log"];

/**
 * Takes what `.gitignore` now ignores out of the workspace's index, as the owner: git ignores only
 * what it doesn't track, and a 0.2.0 session writes the lease in a 0.1.0 workspace, whose commit
 * before the upgrade (or the coordinator's own `add -A`) tracks it. The files stay on disk; the
 * upgrade's commit records the removal. Nothing tracked at those paths, nothing done.
 */
function untrackIgnored(u: UpgradeContext): void {
  const args = ["-C", u.workspace, "rm", "-r", "--cached", "-q", "--ignore-unmatch", "--", ...IGNORED_PATHSPECS];
  runOk("git", args, { env: ownerGitEnv(u.env) });
}

/** `row`, a table row, with a `—` cell put before its last cell; unchanged when it doesn't end in `|`. */
function withWorkerTime(row: string): string {
  const [body, end] = splitEnd(row);
  const trimmed = body.trimEnd();
  if (!trimmed.endsWith("|")) return row;
  const k = trimmed.lastIndexOf("|", trimmed.length - 2);
  if (k < 0) return row;
  return `${trimmed.slice(0, k + 1)} — |${trimmed.slice(k + 1)}${body.slice(trimmed.length)}${end}`;
}

/**
 * `text` with each 0.1.0 header line rewritten as `METRICS_HEADER` (R86), the separator under it
 * widened, and a `—` worker-time cell put in each row of its table; undefined when it holds no
 * 0.1.0 header line.
 */
function metricsRewritten(text: string): string | undefined {
  const lines = text.split("\n");
  let found = false;
  for (let i = 0; i < lines.length; i++) {
    const [line, end] = splitEnd(lines[i] ?? "");
    if (line.trim() !== METRICS_HEADER_0_1) continue;
    found = true;
    lines[i] = `${METRICS_HEADER}${end}`;
    let j = i + 1;
    const [next, nextEnd] = splitEnd(lines[j] ?? "");
    if (SEPARATOR.test(next)) lines[j++] = `${METRICS_SEPARATOR}${nextEnd}`;
    for (; j < lines.length && splitEnd(lines[j] ?? "")[0].trimStart().startsWith("|"); j++) {
      lines[j] = withWorkerTime(lines[j] ?? "");
    }
    i = j - 1;
  }
  return found ? lines.join("\n") : undefined;
}

/** What 0001 does to `metrics.md`: the new text to write, a note, or nothing. */
function metricsPlan(u: UpgradeContext): { text?: string; note?: string } {
  const text = textOf(join(u.workspace, METRICS));
  if (text === undefined) return {};
  const template = readFileSync(join(u.pluginRoot, "templates/workspace", METRICS), "utf8");
  if (text === template) return {};
  // A copy no one changed becomes the current template (spec 3.8, step 5).
  if (text === METRICS_0_1) return { text: template };
  const rewritten = metricsRewritten(text);
  if (rewritten !== undefined) return { text: rewritten };
  if (text.split("\n").some((line) => splitEnd(line)[0].trim() === METRICS_HEADER)) return {};
  return { note: "metrics.md was changed by hand: its header is left as it is" };
}

/** The lines of a factory block that name a level by its old name: `autonomy`, and each line ending in `.autonomy`. */
function oldLevels(entries: Map<string, string>): { key: string; from: string; to: string }[] {
  const out: { key: string; from: string; to: string }[] = [];
  for (const [key, from] of entries) {
    const to = LEVEL_ALIASES.get(from);
    if (to !== undefined && (key === "autonomy" || key.endsWith(".autonomy"))) out.push({ key, from, to });
  }
  return out;
}

/**
 * `factory.md`'s text with each old level name in its factory block renamed (spec 3.8, step 6), and
 * the renames; no renames when there is nothing to rename. Only the value changes: the line keeps
 * its spacing, its key and its line end.
 */
function levelsRenamed(text: string): { text: string; renames: { key: string; from: string; to: string }[] } {
  const lines = text.split("\n");
  const renames: { key: string; from: string; to: string }[] = [];
  const open = lines.findIndex((line) => /^```factory\s*$/.test(splitEnd(line)[0]));
  if (open < 0) return { text, renames };
  for (let i = open + 1; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const [line] = splitEnd(raw);
    if (/^```\s*$/.test(line)) break;
    const start = line.trimStart();
    if (start === "" || start.startsWith("#")) continue;
    const sep = raw.indexOf(": ");
    if (sep < 0) continue;
    const key = raw.slice(0, sep).trim();
    const from = line.slice(sep + 2).trim();
    const to = LEVEL_ALIASES.get(from);
    if (to === undefined || (key !== "autonomy" && !key.endsWith(".autonomy"))) continue;
    lines[i] = `${raw.slice(0, sep + 2)}${raw.slice(sep + 2).replace(from, to)}`;
    renames.push({ key, from, to });
  }
  return { text: lines.join("\n"), renames };
}

/** The local date, `YYYY-MM-DD`, as `factory-changes.md`'s entries give it. */
function today(): string {
  const d = new Date();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** The `factory-changes.md` entries for `renames`, one per renamed line. */
function changeEntries(renames: { key: string; from: string; to: string }[]): string {
  return renames
    .map(
      (r) =>
        `\n## ${today()} — autonomy level renamed by the 0.2.0 upgrade\n` +
        `- what: ${r.key}: ${r.from} is now ${r.to}\n` +
        "- why: the levels are named by how they route a decision (0.2.0)\n",
    )
    .join("");
}

/** The owner's profile's factory block, or none when there is no profile. */
function profileEntries(u: UpgradeContext): Map<string, string> {
  const text = textOf(u.l.profileFile);
  return text === undefined ? new Map() : parseFactoryBlock(text, "profile").entries;
}

/**
 * The lines that set `sandbox.writable` where it is no longer honoured (ruling S14): `factory.md`'s
 * own line and stage lines, and the profile's stage lines. 0001 leaves them for the owner to move.
 */
function strayWritable(u: UpgradeContext): string[] {
  const writable = (key: string): boolean =>
    key === "sandbox.writable" || /^stages\.[^.]+\.sandbox\.writable$/.test(key);
  const project = parseFactoryBlock(textOf(join(u.workspace, FACTORY_MD)) ?? "", "project").entries;
  const notes: string[] = [];
  for (const [key, value] of project) {
    if (!writable(key) || value === "") continue;
    notes.push(
      `factory.md sets ${key}: ${value}, which is no longer honoured there: sandbox.writable belongs in the ` +
        "owner's profile now (~/.config/software-factory/profile.md); move it there by hand",
    );
  }
  for (const [key, value] of profileEntries(u)) {
    if (key === "sandbox.writable" || !writable(key) || value === "") continue;
    notes.push(
      `the profile's stage line ${key}: ${value} is no longer honoured: sandbox.writable counts only as the ` +
        "profile's own line; move it there by hand",
    );
  }
  return notes;
}

/**
 * The repo's `CLAUDE.md` on its main branch, read as a blob, with no textconv and no lazy fetch;
 * undefined when it has none.
 */
function repoClaudeMd(repo: string, branch: string, env: NodeJS.ProcessEnv): string | undefined {
  const blob = `refs/heads/${branch}:CLAUDE.md`;
  const args = ["--no-replace-objects", "--no-optional-locks", "-C", repo, "cat-file", "blob", blob];
  const r = spawnSync("git", args, { env: { ...ownerGitEnv(env), GIT_NO_LAZY_FETCH: "1" }, encoding: "utf8" });
  return r.error === undefined && r.status === 0 ? r.stdout : undefined;
}

/** True when some run's brief holds the toolchain probe's words. */
function probeOnRecord(workspace: string): boolean {
  const runs = join(workspace, "runs");
  let ids: string[];
  try {
    ids = runFolders(runs);
  } catch {
    return false;
  }
  return ids.some((id) => (textOf(join(runs, id, "brief.md")) ?? "").includes("check the toolchain"));
}

const migration: Migration = {
  id: "0001-coordinator-settings",
  introducedIn: "0.2.0",
  summary: "the coordinator's permissions, git-ignored caches, the renamed levels and the template copies",
  notes: [
    "the owner's edits in the main checkout no longer fail a run",
    "small work after the first merge takes the light lane, and the maintaining stage proposes it",
    "fix-rounds.cap at size: small falls from 5 to 3, which checks less",
    "the default models change, for every project: builders and the stand-in builder run on Sonnet (was Opus), " +
      "the final reviewer on Opus at xhigh (was Fable at high), the design checker on Fable (was Opus) and the " +
      "task reviewer at xhigh (was high); a roles line in your profile or factory.md keeps the model and effort you want",
    "the verifier and the scenario writer run at medium effort (was high and xhigh), which checks less",
    "the base words are reported at the start and at each merge only",
    "at autonomous, a major decision, turning down a reviewer's Blocker or Major among them, now goes to a " +
      "board of three or five seats, three to ten runs, which spends more usage",
  ],
  templates: [GITIGNORE, SETTINGS, METRICS],

  check(u) {
    // factory-upgrade checks it first; a migration that records a repo checks it for itself too.
    checkRegistered(u.workspace, u.l);
    const { repo } = productRepo(u);
    const { project } = projectName(u);
    const changes: Change[] = [];
    if (readFactoryVersion(u.workspace) === undefined) changes.push({ how: "write", path: VERSION });
    if (mergedSettings(u, repo, project).changed) changes.push({ how: "merge", path: SETTINGS });
    if (ignoredAdded(textOf(join(u.workspace, GITIGNORE)) ?? "") !== undefined) {
      changes.push({ how: "add-lines", path: GITIGNORE });
    }
    if (metricsPlan(u).text !== undefined) changes.push({ how: "write", path: METRICS });
    if (levelsRenamed(textOf(join(u.workspace, FACTORY_MD)) ?? "").renames.length > 0) {
      changes.push({ how: "write", path: FACTORY_MD }, { how: "add-lines", path: CHANGES });
    }
    return changes;
  },

  ownerNotes(u) {
    const notes: string[] = [];
    const { repo, recorded } = productRepo(u);
    if (!recorded) {
      notes.push(
        `the workspace will record ${repo}, the repo factory.md names, as its product repo (factory.repo in its ` +
          ".git/config): the tools then run git only there; check it is this factory's repo",
      );
    }
    for (const r of oldLevels(profileEntries(u))) {
      notes.push(`the profile still says ${r.key}: ${r.from}, which works until 1.0; its new name is ${r.to}`);
    }
    const metrics = metricsPlan(u).note;
    if (metrics !== undefined) notes.push(metrics);
    notes.push(...strayWritable(u));
    return notes;
  },

  repoNotes(u) {
    const { repo } = productRepo(u);
    const notes: string[] = [];
    const main = u.c.values.get("main-branch")?.value || "main";
    const placeholder = render(readFileSync(join(u.pluginRoot, "templates/repo/CLAUDE.md"), "utf8"), {
      project: setting(u, "project"),
    });
    const claudeMd = repoClaudeMd(repo, main, u.env);
    if (claudeMd === undefined || claudeMd === placeholder) {
      notes.push("the repo's CLAUDE.md is missing, or still setup's placeholder: the next plan's first task writes it");
    }
    if (!probeOnRecord(u.workspace)) notes.push("no toolchain probe is on record: the next intake runs one");
    return notes;
  },

  apply(u) {
    checkRegistered(u.workspace, u.l);
    const { repo, recorded } = productRepo(u);
    const named = projectName(u);
    if (readFactoryVersion(u.workspace) === undefined) {
      writeFactoryVersion(u.workspace, { madeBy: "unknown", migrations: [] });
    }
    const said: string[] = [];
    if (!recorded) {
      recordRepo(u.workspace, repo, u.env);
      said.push(`factory.repo: ${repo}`);
    }
    if (!named.recorded) recordProject(u.workspace, named.project, u.env);
    const settings = mergedSettings(u, repo, named.project);
    if (settings.changed) {
      mkdirSync(dirname(join(u.workspace, SETTINGS)), { recursive: true });
      writeFileSync(join(u.workspace, SETTINGS), settings.text);
    }
    const ignore = ignoredAdded(textOf(join(u.workspace, GITIGNORE)) ?? "");
    if (ignore !== undefined) writeFileSync(join(u.workspace, GITIGNORE), ignore);
    untrackIgnored(u);
    const metrics = metricsPlan(u).text;
    if (metrics !== undefined) writeFileSync(join(u.workspace, METRICS), metrics);
    const factoryMd = levelsRenamed(textOf(join(u.workspace, FACTORY_MD)) ?? "");
    if (factoryMd.renames.length > 0) {
      // The record first: a run cut short between the two writes repeats an entry, and never loses one.
      appendFileSync(join(u.workspace, CHANGES), changeEntries(factoryMd.renames));
      writeFileSync(join(u.workspace, FACTORY_MD), factoryMd.text);
    }
    return said;
  },
};

export default migration;
