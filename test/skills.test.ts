import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { USAGE as CONFIG_USAGE, parseConfigArgs } from "../src/config/cli.ts";
import { PROJECT_NAME, knownRoles, loadConfig, validate } from "../src/config/resolve.ts";
import type { Effective } from "../src/config/resolve.ts";
import { USAGE as GUARD_USAGE, parseGuardArgs } from "../src/guard/cli.ts";
import { loadPatterns } from "../src/guard/patterns.ts";
import { USAGE as INIT_USAGE, parseInitArgs } from "../src/init/cli.ts";
import { coordinatorRules, ruleCovers } from "../src/init/permissions.ts";
import { USAGE as METRICS_USAGE, parseMetricsArgs } from "../src/metrics/cli.ts";
import { USAGE as BAR_USAGE, parseBarArgs } from "../src/bar/cli.ts";
import { USAGE as MEMORY_USAGE, parseMemoryArgs } from "../src/memory/cli.ts";
import { USAGE as PLAN_USAGE, parsePlanArgs } from "../src/plan/cli.ts";
import { MILESTONE_ID, ROLE_NAME, RUN_ID_FORM, USAGE as RUN_USAGE, WORK_SLUG, parseFactoryRunArgs } from "../src/run/args.ts";
import { USAGE as TALLY_USAGE, parseTallyArgs } from "../src/board/cli.ts";
import { USAGE as BRANCH_USAGE, parseBranchArgs } from "../src/branch/cli.ts";
import { USAGE as LAND_USAGE, parseLandArgs } from "../src/land/cli.ts";
import { MERGE_USAGE, parseMergeArgs } from "../src/merge/cli.ts";
import { USAGE as PUSH_USAGE, parsePushArgs } from "../src/push/cli.ts";
import { USAGE as DEPLOY_USAGE, parseDeployArgs } from "../src/deploy/cli.ts";
import { USAGE as UPGRADE_USAGE, parseUpgradeArgs } from "../src/upgrade/cli.ts";
import { METRICS_HEADER_050 } from "../src/upgrade/migrations/0003-quality-and-memory.ts";
import { layout } from "../src/lib/paths.ts";
import { ENGINES } from "../src/engines/index.ts";
import { preflight } from "../src/run/preflight.ts";
import { builderRoles, composePrompt, parseRoleFile, promptSources, resolveRole } from "../src/run/roles.ts";
import { tempDir } from "./helpers/tmp.ts";
import { MANUAL as PROBES_MANUAL, PROBES } from "./probes/copilot-probes.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The `.md` files under `dir` (relative to the repo), recursively; none when it doesn't exist. */
function markdownFiles(dir: string): string[] {
  const full = join(root, dir);
  if (!existsSync(full)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(full, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name.endsWith(".md")) out.push(join(entry.parentPath, entry.name));
  }
  return out.sort();
}

function frontmatter(text: string): { fields: Map<string, string>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  const fields = new Map<string, string>();
  if (!match?.[1]) return { fields, body: text };
  for (const line of match[1].split("\n")) {
    const field = /^([\w-]+):\s*(.*)$/.exec(line);
    if (field?.[1] !== undefined && field[2] !== undefined) fields.set(field[1], field[2].trim());
  }
  return { fields, body: text.slice(match[0].length) };
}

/**
 * The sample value each `<name>` placeholder of a command example stands for. A placeholder not
 * listed here fails the check, so a new one gets a sample that the tool's parser really accepts.
 */
const SAMPLES: Record<string, string> = {
  project: "sample-app",
  repo: "/samples/repo",
  workspace: "/samples/factories/sample-app",
  folder: "/samples/folder",
  dir: "/samples/dir",
  file: "/samples/file.md",
  brief: "briefs/sample.md",
  path: "/samples/input.md",
  role: "builder",
  milestone: "M1",
  id: "M1",
  "run-id": "r0001",
  "new-run-id": "r0002",
  base: "HEAD~1",
  head: "HEAD",
  range: "main..HEAD",
  model: "opus",
  effort: "high",
  key: "autonomy",
  slug: "samplework",
  "main-branch": "main",
  integration: "/samples/worktrees/sample-app/integration",
  hooks: "/samples/repo/.git/hooks",
  "integration-gitdir": "/samples/repo/.git/worktrees/integration",
  n: "3",
  size: "small",
  scope: "services/api",
  "decision-id": "D0001",
  tags: "auth,ui",
};

/** `bin/factory-briefing`'s usage line, which the mirror below follows (a test holds them equal). */
const BRIEFING_USAGE = "usage: factory-briefing [--hook | --take-lease] [--workspace <dir>]";

/** The factory's tools, each with the parser its CLI uses. A tool not listed here fails the check. */
const PARSERS: Record<string, (argv: string[]) => unknown> = {
  "factory-run": (argv) => parseFactoryRunArgs(argv, "/samples/workspace"),
  "factory-init": parseInitArgs,
  "factory-guard": parseGuardArgs,
  "factory-config": parseConfigArgs,
  "factory-metrics": parseMetricsArgs,
  "factory-bar": (argv) => parseBarArgs(argv, "/samples/workspace"),
  "factory-memory": (argv) => parseMemoryArgs(argv, "/samples/workspace"),
  "factory-plan": parsePlanArgs,
  "factory-tally": parseTallyArgs,
  "factory-branch": (argv) => parseBranchArgs(argv, "/samples/workspace"),
  "factory-land": (argv) => parseLandArgs(argv, "/samples/workspace"),
  "factory-merge": (argv) => parseMergeArgs(argv, "/samples/workspace"),
  "factory-push": (argv) => parsePushArgs(argv, "/samples/workspace"),
  "factory-deploy": (argv) => parseDeployArgs(argv, "/samples/workspace"),
  "factory-upgrade": parseUpgradeArgs,
  // bash, with no parser to import: this mirrors BRIEFING_USAGE.
  "factory-briefing": (argv) => {
    const { values } = parseArgs({
      args: argv,
      options: { hook: { type: "boolean" }, "take-lease": { type: "boolean" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: false,
    });
    if (values.workspace === "") throw new Error("--workspace is empty");
    if (values.hook === true && values["take-lease"] === true) throw new Error("--hook and --take-lease together");
    return values;
  },
};

/** The lines inside fenced code blocks (``` or ~~~, of any length), with their 1-based line numbers. */
function fencedLines(text: string): { line: string; n: number }[] {
  const out: { line: string; n: number }[] = [];
  let fence: string | undefined;
  text.split("\n").forEach((line, i) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === undefined) {
      if (marker !== undefined) fence = marker;
    } else if (
      marker !== undefined &&
      marker[0] === fence[0] &&
      marker.length >= fence.length &&
      line.trim() === marker
    ) {
      fence = undefined;
    } else {
      out.push({ line, n: i + 1 });
    }
  });
  return out;
}

/**
 * A shell line's simple commands, each as its words and its own text: quotes and backslashes are
 * undone, the line is split at `&&`, `||`, `|`, `;` and `&`, redirections and their targets are
 * dropped, and a `#` that starts a word ends the line.
 */
function shellCommands(line: string): { words: string[]; text: string }[] {
  const commands: { words: string[]; text: string }[] = [];
  let start = 0;
  let stop = line.length;
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let skipNext = false;
  const endWord = (): void => {
    if (inWord) {
      if (skipNext) skipNext = false;
      else words.push(word);
    }
    word = "";
    inWord = false;
  };
  const endCommand = (end: number): void => {
    endWord();
    if (words.length > 0) commands.push({ words, text: line.slice(start, end) });
    words = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? "";
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      word += line.slice(i + 1, end < 0 ? line.length : end);
      inWord = true;
      i = end < 0 ? line.length : end;
    } else if (c === '"') {
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === "\\" && i + 1 < line.length) i++;
        word += line[i] ?? "";
        i++;
      }
      inWord = true;
    } else if (c === "\\") {
      word += line[i + 1] ?? "";
      inWord = true;
      i++;
    } else if (/\s/.test(c)) {
      endWord();
    } else if (c === "#" && !inWord) {
      stop = i;
      break;
    } else if (c === "&" || c === "|" || c === ";") {
      if (c === "&" && line[i + 1] === ">") {
        // `&>` and `&>>`: a redirection of both streams.
        endWord();
        i += line[i + 2] === ">" ? 2 : 1;
        skipNext = true;
        continue;
      }
      endCommand(i);
      if ((c === "&" || c === "|") && line[i + 1] === c) i++;
      start = i + 1;
    } else if (c === "<" && /^<[^<>\s]+>/.test(line.slice(i))) {
      // A `<name>` placeholder, kept whole in its word.
      const end = line.indexOf(">", i);
      word += line.slice(i, end + 1);
      inWord = true;
      i = end;
    } else if (c === ">" || c === "<") {
      // A redirection: `N>`, `>`, `>>`, `<`, `>&N`; its target is the next word, unless it is `>&N`.
      if (/^\d+$/.test(word)) {
        word = "";
        inWord = false;
      } else endWord();
      if (line[i + 1] === c) i++;
      if (line[i + 1] === "&") {
        i++;
        while (/\d/.test(line[i + 1] ?? "")) i++;
        if (line[i + 1] === "-") i++;
      } else skipNext = true;
    } else {
      word += c;
      inWord = true;
    }
  }
  endCommand(stop);
  return commands;
}

/**
 * The tool a command's first word names (`factory-run`, or `…/bin/factory-run`), or undefined: a
 * file name such as `factory-changes.md` is no tool.
 */
function toolOf(first: string): string | undefined {
  return /^(?:\S*\/bin\/)?(factory-[a-z-]+)$/.exec(first)?.[1];
}

/**
 * Checks every command of the factory's tools in the fenced blocks of `files`: each `<name>`
 * placeholder is replaced by its sample, and the words go through the tool's own parser. Returns
 * how many commands were checked and one `<file>:<line>: <why>` per failure: an unknown tool, a
 * placeholder with a space in it or with no sample, or a line the parser refuses.
 */
function checkCommandLines(files: string[]): { checked: number; failures: string[] } {
  let checked = 0;
  const failures: string[] = [];
  for (const file of files) {
    const where = relative(root, file);
    const lines = fencedLines(readFileSync(file, "utf8"));
    for (let k = 0; k < lines.length; k++) {
      const first = lines[k];
      if (first === undefined) continue;
      const n = first.n;
      let line = first.line;
      // A trailing backslash continues the command on the next line.
      while (line.endsWith("\\") && k + 1 < lines.length) line = `${line.slice(0, -1)} ${lines[++k]?.line ?? ""}`;
      for (const { words, text } of shellCommands(line)) {
        const head = words[0] ?? "";
        const tool = toolOf(head);
        if (tool === undefined) continue;
        checked++;
        const parse = PARSERS[tool];
        if (parse === undefined) {
          failures.push(`${where}:${n}: unknown tool ${head}`);
          continue;
        }
        // A placeholder holds no space: the shell would split it, and the check would read a redirect.
        const spaced = /<[^<>\s]*\s[^<>]*>/.exec(text)?.[0];
        if (spaced !== undefined) {
          failures.push(`${where}:${n}: a placeholder with a space: ${spaced}`);
          continue;
        }
        const unknown: string[] = [];
        const argv = words.slice(1).map((w) =>
          w.replace(/<([^<>]*)>/g, (_m, name: string) => {
            const sample = SAMPLES[name];
            if (sample === undefined) unknown.push(`<${name}>`);
            return sample ?? "";
          }),
        );
        if (unknown.length > 0) {
          failures.push(`${where}:${n}: no sample for ${unknown.join(", ")} (add one to SAMPLES)`);
          continue;
        }
        try {
          parse(argv);
        } catch (e) {
          failures.push(`${where}:${n}: ${tool} refuses it: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }
  return { checked, failures };
}

test("the samples match the forms the tools check", () => {
  assert.match(SAMPLES.project ?? "", PROJECT_NAME);
  assert.match(SAMPLES.milestone ?? "", MILESTONE_ID);
  assert.match(SAMPLES.id ?? "", MILESTONE_ID);
  assert.match(SAMPLES["run-id"] ?? "", RUN_ID_FORM);
  assert.match(SAMPLES.role ?? "", ROLE_NAME);
  assert.match(SAMPLES.slug ?? "", WORK_SLUG);
});

test("every command line in a fenced block of skills/, roles/, trial/ or the README parses", () => {
  const readme = join(root, "README.md");
  assert.ok(existsSync(readme), "README.md is missing");
  const trial = markdownFiles("trial");
  assert.ok(trial.length > 0, "trial/ has no Markdown files");
  const files = [...markdownFiles("skills"), ...markdownFiles("roles"), ...trial, readme];
  const { checked, failures } = checkCommandLines(files);
  assert.deepEqual(failures, []);
  assert.ok(checked > 0, "no command line was found in skills/ or roles/");
  for (const file of [join(root, "trial/runbook.md"), readme]) {
    assert.ok(checkCommandLines([file]).checked > 0, `no command line was found in ${relative(root, file)}`);
  }
});

test("the README gives each tool's usage line as the tool prints it", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const usages = [RUN_USAGE, INIT_USAGE, GUARD_USAGE, CONFIG_USAGE, METRICS_USAGE, BAR_USAGE, MEMORY_USAGE, PLAN_USAGE, TALLY_USAGE, BRANCH_USAGE, LAND_USAGE, MERGE_USAGE, PUSH_USAGE, DEPLOY_USAGE, UPGRADE_USAGE];
  usages.push(BRIEFING_USAGE);
  for (const usage of usages) {
    assert.ok(readme.includes(`${usage}\n`), `the README doesn't give ${usage.split("\n")[0] ?? ""}`);
  }
});

test("the README's factory-merge line says what the tool does, and no more", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const line = readme.split("\n").find((l) => l.startsWith("- `factory-merge` "));
  assert.ok(line !== undefined, "the README has no factory-merge line");
  const codes = ["unknown-run", "bad-run-record", "run-live", "not-mergeable", "no-head", "no-integration", "not-on-work", "integration-dirty"];
  codes.push("in-work", "unrecorded-merge", "sibling-ancestor", "merge-conflict", "plan-drift", "guard-hit", "git-failed", "lock-busy");
  for (const code of codes) assert.ok(line.includes(`\`${code}\``), `the README's factory-merge line doesn't name ${code}`);
  for (const anchor of [
    "takes a run id, or `--main <slug>` (below), reads the slug from the run's record",
    "the merge, and every check of the run and of the work branch it merges onto, run under the runs' lock",
    "own commits of a run that isn't on this run's line",
    "a merge that fails is undone with `git merge --abort`, and when that fails too it says so",
    "it adopts a merge of the run's head already on the work branch when it is the only one, exactly git's merge of the head, no run's own commit, and passes the commit-set, plan and guard checks as of its first parent",
    "prints `<run-id> T<n> adopted <sha7>`",
    "a merge of the head that fails a check is refused `in-work` with that check's reason",
    "`factory-merge --main <slug>` brings the main branch's tip into `work/<slug>`",
    "no guard scan and no record",
    "`up to date`",
    "`<main-branch> <sha7> brought into work/<slug> in <sha7> onto <sha7>`",
    "a `main-branch` that names a `factory/`, `spike/` or `work/` branch (`bad-config`)",
    "your main checkout not on the main branch (`not-on-main`)",
  ]) {
    assert.ok(line.includes(anchor), `the README's factory-merge line doesn't say ${anchor}`);
  }
  for (const stale of ["all under the runs' lock", "another task's or another run's own commits", "`--main` is not yet a mode it runs", "a head already on the work branch, or a merge on it"]) {
    assert.equal(line.includes(stale), false, `the README's factory-merge line still says ${stale}`);
  }
});

test("the command check catches a bad flag or value, an unknown tool and a bad placeholder, and skips file names", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "bad.md");
  writeFileSync(
    file,
    [
      "# Sample",
      "",
      "```sh",
      "factory-run <role> --brief <brief> --base <base> --keep",
      "cd <workspace> && factory-config check --workspace <workspace> >/dev/null 2>&1",
      "factory-run <role> --brief <brief> --base <base> --bogus",
      "factory-runn <role> --brief <brief> --base <base>",
      "factory-metrics --milestone <milestone-name>",
      "factory-run <role> --brief <brief> --base <base> --run rNNNN",
      "factory-init <project> \\",
      "  --repo <repo> --dry-run --force",
      "factory-changes.md",
      "factory-run <role> --brief <brief file> --base <base>",
      'echo "<not a placeholder>" && factory-config check --workspace <workspace>',
      "```",
      "",
    ].join("\n"),
  );
  const { checked, failures } = checkCommandLines([file]);
  assert.equal(checked, 9);
  const rel = relative(root, file);
  assert.equal(failures.length, 6, failures.join("\n"));
  const first = failures[0] ?? "";
  assert.ok(first.startsWith(`${rel}:6: factory-run refuses it: `), first);
  assert.match(first, /bogus/);
  assert.match(failures[1] ?? "", /:7: unknown tool factory-runn$/);
  assert.match(failures[2] ?? "", /:8: no sample for <milestone-name>/);
  assert.match(failures[3] ?? "", /:9: factory-run refuses it: --run must look like r0001/);
  assert.match(failures[4] ?? "", /:10: factory-init refuses it: .*force/);
  assert.match(failures[5] ?? "", /:13: a placeholder with a space: <brief file>$/);
});

test("the factory-briefing mirror follows bin/factory-briefing's usage line", () => {
  const script = readFileSync(join(root, "bin/factory-briefing"), "utf8");
  assert.equal(/^usage='([^']*)'$/m.exec(script)?.[1], BRIEFING_USAGE);
});

test("the command's frontmatter has description and argument-hint, and its body names the skill", () => {
  const commands = markdownFiles("commands");
  assert.ok(
    commands.some((f) => basename(f) === "factory-setup.md"),
    "commands/factory-setup.md is missing",
  );
  for (const file of commands) {
    const { fields, body } = frontmatter(readFileSync(file, "utf8"));
    assert.ok(fields.get("description"), `${file} has no description`);
    assert.ok(fields.get("argument-hint"), `${file} has no argument-hint`);
    const skill = /software-factory:([a-z0-9-]+)/.exec(body)?.[1];
    assert.ok(skill !== undefined, `${file} names no skill as software-factory:<name>`);
    assert.ok(existsSync(join(root, "skills", skill, "SKILL.md")), `${file} names a missing skill ${skill}`);
    assert.ok(body.includes("$ARGUMENTS"), `${file} doesn't pass $ARGUMENTS`);
  }
});

test("the setup skill has its trigger, its commands and the namespaced command name", () => {
  const file = join(root, "skills/factory-setup/SKILL.md");
  assert.ok(existsSync(file), "skills/factory-setup/SKILL.md is missing");
  const { fields, body } = frontmatter(readFileSync(file, "utf8"));
  assert.equal(fields.get("name"), "factory-setup");
  assert.equal(
    fields.get("description"),
    "Use when the owner runs /factory-setup or asks to start a new project with the software factory.",
  );
  for (const anchor of [
    "/software-factory:factory-setup",
    "factory-init <project> --repo <repo> --dry-run",
    "check code-root: outside",
    "sandbox.code-root",
    "factory-config check",
    "claude plugin install superpowers@claude-plugins-official",
    "check worker-login: missing",
    "profile: created",
    "cd <workspace> && claude",
    "factory-init --check-login",
    'r=$(cd "<repo>" && pwd -P) && c=$(cd "<folder>" && pwd -P)',
    "`$HOME`",
    "130",
    "143",
    // A folder with code, made a repo on the owner's OK (spec 4.2, R34).
    "factory-init --git-preview <repo>",
    "factory-init <project> --repo <repo> --git-init",
    "--accept-flagged",
    "repo-flagged",
    // Refused before any preview, and never read as "not in a repo" (final review, Important 2 and 3).
    "repo-too-wide",
    "repo-git-refused",
    // A folder of a monorepo: the repo's top folder, with the folder as its scope (spec 7.3).
    "repo-not-top",
    "--scope <folder>",
    "secret?",
    "build?",
    "large:",
    "gitignore: absent",
    // Uncommitted changes, and onboarding first (spec 4.1, 4.3).
    "repo: uncommitted:",
    "repo: holds work",
    "never commits, stashes, cleans or switches branches",
    // The workspace's allow rules apply only once the folder is trusted (Q18).
    "accept Claude Code's trust prompt",
    // The owner's checkout is theirs while runs go, and CLAUDE.md comes from onboarding or the first plan (spec 7.1, 6.3).
    "no longer fail a run",
    "in the first plan",
  ]) {
    assert.ok(body.includes(anchor), `the setup skill doesn't say ${anchor}`);
  }
  for (const gone of ["main-checkout-changed", "leave this checkout as it is"]) {
    assert.equal(body.includes(gone), false, `the setup skill still says ${gone}`);
  }
  // Every refusal code the skill names is one factory-init has.
  const source = ["plan.ts", "preview.ts", "apply.ts", "cli.ts"]
    .map((f) => readFileSync(join(root, "src/init", f), "utf8"))
    .join("\n");
  for (const [, code] of body.matchAll(/`((?:repo|git-init)-[a-z-]+)`/g)) {
    assert.ok(source.includes(`"${code}"`), `the setup skill names ${code ?? ""}, which factory-init doesn't refuse with`);
  }
  // The login runs in the owner's own terminal, never through the session, and its check is init's.
  for (const gone of ["! <command>", "env -i"]) {
    assert.equal(body.includes(gone), false, `the setup skill still says ${gone}`);
  }
});

const COORDINATOR = "skills/factory-coordinator";

/** The coordinator skill's SKILL.md, or one of its references, as text; fails when it is missing. */
function coordinatorFile(rel: string): string {
  const file = join(root, COORDINATOR, rel);
  assert.ok(existsSync(file), `${COORDINATOR}/${rel} is missing`);
  return readFileSync(file, "utf8");
}

/** The floor (Global Constraints, design §8), each bullet as the plan writes it. */
const FLOOR = [
  "a push, a publish, a release, or anything else that leaves the owner's machine (unless the project's `factory.md` pre-authorizes pushes to a named remote with `push.remote`)",
  "sudo, system settings, accounts, credentials and secrets",
  "spending money beyond the AI calls",
  "deleting data or history (a force-push, a removed branch that holds unmerged work)",
  "a change of the project's direction (its platform, its main technology, its scope, or a design decision the owner made), a change of stage included",
  "anything the coordinator isn't sure belongs on this list",
];

/** The owner's standing rules (design §3). */
const STANDING_RULES = [
  "never push, publish, run sudo, change system settings, create accounts or handle credentials without the owner",
  "no real personal data in repos, tests or logs",
  "logs carry ids, codes, counts and durations, never content",
  "every feature leaves a trace (comprehensive logging)",
  "no terms-of-service talk in design docs",
  "use they/them for people",
];

/**
 * The check-in's prompt, word for word: one form at both `auto-resume` settings (spec 9, For the owner 10b
 * and 10c), the idle count and the notify-only form gone.
 */
const CHECK_IN_PROMPT =
  'Factory check-in for <workspace>: run factory-briefing; handle what it lists under "Needs attention", silent runs included, ' +
  "restarting limit-stopped runs whose reset has passed or that moved (a `reserve` in its record), once per task (supervision.md); " +
  "continue if nothing waits on the owner. At auto-resume off, handle each flagged run as runs.md says, recovering a stuck run of " +
  "the same task included, start, restart or continue nothing else, and tell the owner in one line what you found and did. " +
  "If no run is live or limit-stopped, delete this check-in with CronDelete and say so in one line. Otherwise reply in one line.";

/** The decision log's line form (spec 13.5, R76): an id, a class and who decided. */
const DECISION_FORMAT = "- <date> [<context>] D<NNNN> <class> <who>: <what> — <why> — <cost if wrong>";

test("the coordinator skill has its trigger, the floor, the standing rules, the decision line and the check-in", () => {
  const { fields, body } = frontmatter(coordinatorFile("SKILL.md"));
  assert.equal(fields.get("name"), "factory-coordinator");
  assert.equal(
    fields.get("description"),
    "Use in a software factory workspace (a folder holding factory.md and ledger/) to run its project as the coordinator.",
  );
  for (const anchor of [
    ...FLOOR.map((b) => `- ${b}\n`),
    ...STANDING_RULES.map((r) => `- ${r}\n`),
    "Never downgrade",
    "factory-briefing",
    "factory-config show",
    "CronCreate",
    CHECK_IN_PROMPT,
    DECISION_FORMAT,
    "factory-run",
    "auto-memory",
    // Decisions replace rulings (spec 13.2, 13.5), and the floor's direction holds at every level (13.6).
    "## Decisions",
    "[decisions.md](references/decisions.md)",
    "at every level, `autonomous` and any window included",
  ]) {
    assert.ok(body.includes(anchor), `the coordinator skill doesn't say ${anchor.trim()}`);
  }
  assert.equal(body.includes("## Rulings"), false, "SKILL.md still has a Rulings section");
});

test("one check-in at both auto-resume settings: it supervises at off, starts no new work there, and a limit stop waits for the owner", () => {
  const files: [string, string, string[]][] = [
    [
      "SKILL.md",
      coordinatorFile("SKILL.md"),
      [
        CHECK_IN_PROMPT,
        "factory-config get auto-resume",
        "CronList",
        "CronDelete",
        "never polled",
        "make the check-in with CronCreate, at both `auto-resume` settings",
        "`*/20 * * * *`",
        "don't add a second check-in for this workspace",
        "A fire while a run is live is the silence watch",
        "starts, restarts or continues nothing else",
        "Make no one-shot at a reset",
        "A usage reset gets a one-shot check-in of its own",
        "Once no run is live or limit-stopped",
        "Starting a run makes the check-in when CronList shows none for this workspace.",
        "the check-in stays as it is, since its prompt reads the setting at each fire",
      ],
    ],
    [
      "runs.md",
      coordinatorFile("references/runs.md"),
      [
        "no run is live or limit-stopped",
        "CronDelete",
        "### At `auto-resume: on`",
        "### At `auto-resume: off`",
        "nothing restarts until",
        "when the owner asks where things stand",
        "at a check-in, for a flagged run (the coordinator skill, step 4)",
        "lasts while any run is live or limit-stopped, at both settings of `auto-resume`",
        "At `off` it handles each flagged run as this file says, recovering a stuck run of the same task included",
        "No one-shot at the reset",
        "Starting a run makes it when CronList shows none for this workspace.",
      ],
    ],
    [
      "learning.md",
      coordinatorFile("references/learning.md"),
      [
        "A change of `auto-resume`",
        "The check-in supervises at both settings",
        "a check-in runs every 20 minutes while a run is live or limit-stopped at both",
        "at `off`, no new work spends the owner's usage pool while they are away",
      ],
    ],
    ["trial/runbook.md", readFileSync(join(root, "trial/runbook.md"), "utf8"), ["auto-resume: on"]],
    [
      "trial/onboarding/runbook.md",
      readFileSync(join(root, "trial/onboarding/runbook.md"), "utf8"),
      [
        "it shows one check-in, every 20 minutes (its prompt starts `Factory check-in for <workspace>:`); at the end it shows none.",
        "At no point is there a one-shot job.",
      ],
    ],
    ["README.md", readFileSync(join(root, "README.md"), "utf8"), ["auto-resume"]],
  ];
  for (const [name, text, anchors] of files) {
    for (const anchor of anchors) assert.ok(text.includes(anchor), `${name} doesn't say ${anchor}`);
  }
});

test("the notify-only check-in and the idle count are gone from the coordinator skill (For the owner 10c)", () => {
  const docs: [string, string][] = [
    ["SKILL.md", coordinatorFile("SKILL.md")],
    ...readdirSync(join(root, "skills/factory-coordinator/references")).map((f): [string, string] => [f, coordinatorFile(`references/${f}`)]),
    ["trial/onboarding/runbook.md", readFileSync(join(root, "trial/onboarding/runbook.md"), "utf8")],
  ];
  for (const [name, text] of docs) {
    for (const gone of ["notify-only", "notify only", "check-in-idle", "third check-in in a row", "it only notifies"]) {
      assert.ok(!text.includes(gone), `${name} still says ${gone}`);
    }
  }
});

test("SKILL.md's tools line names factory-bar and factory-memory, and factory-run's --peek, --continues and --steer", () => {
  const tools = coordinatorFile("SKILL.md")
    .split("\n")
    .find((line) => line.startsWith("The factory's tools ("));
  for (const name of ["`factory-bar`", "`factory-memory`", "`--peek`", "`--continues`", "`--steer`", "[supervision.md](references/supervision.md)"]) {
    assert.ok(tools?.includes(name), `the tools line doesn't name ${name}`);
  }
});

test("the old check-in wording is gone: no line says there is no check-in at off", () => {
  const docs: [string, string][] = [
    ["SKILL.md", coordinatorFile("SKILL.md")],
    ...readdirSync(join(root, "skills/factory-coordinator/references")).map((f): [string, string] => [f, coordinatorFile(`references/${f}`)]),
    ...["README.md", "defaults/factory.md", "templates/profile.md"].map((f): [string, string] => [f, readFileSync(join(root, f), "utf8")]),
    // The owner follows the trial runbooks live, so they must not call a notify-only check-in a failure.
    ...["trial", "trial/onboarding"].flatMap((d) =>
      readdirSync(join(root, d))
        .filter((f) => f.endsWith(".md"))
        .map((f): [string, string] => [`${d}/${f}`, readFileSync(join(root, d, f), "utf8")]),
    ),
  ];
  for (const [name, text] of docs) {
    for (const gone of [
      "make no check-in",
      "exists only at `auto-resume: on`",
      "At `off` there is none",
      "At `off`, there is none",
      "no check-in and no one-shot",
      "no scheduled check-ins",
      "nothing is scheduled",
      "**No check-in.**",
      "At no point is there a check-in",
      "only tells you what finished",
    ]) {
      assert.ok(!text.includes(gone), `${name} still says ${gone}`);
    }
  }
});

test("the check-in lasts while a run is live or limit-stopped, in the owner's docs as in the skill (final fix wave)", () => {
  const docs: [string, string][] = [
    ["SKILL.md", coordinatorFile("SKILL.md")],
    ...readdirSync(join(root, "skills/factory-coordinator/references")).map((f): [string, string] => [f, coordinatorFile(`references/${f}`)]),
    ...["README.md", "defaults/factory.md", "templates/profile.md"].map((f): [string, string] => [f, readFileSync(join(root, f), "utf8")]),
    // The 0.5.0 entry only: an older release's entry says what that release did.
    ["CHANGELOG.md", (readFileSync(join(root, "CHANGELOG.md"), "utf8").split(/^## 0\.4\.0/m)[0] ?? "")],
  ];
  const short = /(?:while (?:any|a) run is live|once no run is live)(?! or limit-stopped)/;
  for (const [name, text] of docs) {
    for (const sentence of text.split(/(?<=\.)\s+/)) {
      if (!/check-in|CronDelete/.test(sentence)) continue;
      const m = short.exec(sentence);
      // A run's completion notice handled while another is live is the briefing's, not the check-in's span.
      if (m !== null && !/another run is live/.test(sentence)) assert.fail(`${name} gives the check-in a shorter span: ${sentence.slice(0, 160)}`);
    }
  }
});

test("every command that may outlive the turn runs in the background with a notice, never detached; the hook refuses a detach", () => {
  for (const [name, text] of [
    ["SKILL.md", coordinatorFile("SKILL.md")],
    ["runs.md", coordinatorFile("references/runs.md")],
  ] as const) {
    for (const anchor of [
      "Every command that may outlive the turn (a run, a suite, a build, a deploy, any long tool) is started with the Bash tool's `run_in_background`, or watched with Monitor, so its end produces a notice.",
      "Never detach it with a trailing `&`, `nohup`, `setsid`, `disown`, `( … & )` or a terminal multiplexer: a detached command ends without a notice, and its result waits unseen.",
      "When a notice arrives, act on it in that turn: never end a turn with a finished result unhandled.",
      "`factory-bash-check`",
      "refuses the common detaching forms",
    ]) {
      assert.ok(text.includes(anchor), `${name} doesn't say ${anchor}`);
    }
  }
  // The hook's reach, said no stronger than the code (security m3).
  const changelog = readRepo("CHANGELOG.md").split("\n").find((l) => l.startsWith("- **The `factory-bash-check` hook.**")) ?? "";
  for (const anchor of ["refuses the common detaching forms", "not a security boundary", "a command built from a variable gets past"]) {
    assert.ok(changelog.includes(anchor), `the changelog's hook line doesn't say ${anchor}`);
  }
});

test("parallel.md's dependencies and environment: each clone installs its own, never linked; why; NEEDS_CONTEXT; the controller's check", () => {
  const text = coordinatorFile("references/parallel.md");
  for (const anchor of [
    "## Dependencies and the environment",
    // 1. Each clone its own install, never a link.
    "Every parallel clone or worktree installs its own dependencies, with the project's own install command (lifecycle scripts off where the toolchain allows)",
    "A dependency folder (`node_modules`, a virtualenv, `vendor`) is never linked or shared between clones, and never points outside its clone.",
    // 2. Why.
    "an ignore rule ending in a slash (`node_modules/`) matches folders, not links",
    "so every dirty-tree check fails",
    "a lookup that leaves the clone fails (`EPERM`) while a real install passes",
    // 3. A builder stops.
    "When the environment fails, a builder stops and reports `NEEDS_CONTEXT` with the failure",
    "It never patches production code, `.gitignore`, lockfiles or any file outside its task's Files list to get round it.",
    // 4. The controller, outside the factory: the coordinator runs no product code, and no worker unsets every GIT_*.
    "4. A controller outside the factory, when one checks the work, verifies each task in its own clone, with its own install and with every `GIT_*` variable unset",
    "You never do: you run no product code ([SKILL.md](../SKILL.md), Isolation). Your check of a task is its workers' reports and the suite run, each in its own clone with its own install.",
    "Never put that `GIT_*` clause into a worker's brief: a worker keeps the runner's own git variables ([runs.md](runs.md)).",
    // Points 1 and 3 reach the builders: parallel.md is the coordinator's, so the brief carries them.
    "Every parallel builder's brief says points 1 and 3, in your words: its clone installs its own dependencies and links none, and when the environment fails it stops and reports `NEEDS_CONTEXT`, patching nothing to get round it.",
  ]) {
    assert.ok(text.includes(anchor), `parallel.md doesn't say ${anchor}`);
  }
  const point4 = text.split("\n").find((line) => line.includes("verifies each task in its own clone"));
  assert.ok(point4 && !point4.includes("(you,"), `parallel.md's point 4 makes the coordinator the one who verifies: ${point4}`);
  // The trap's old wording is absent from every coordinator file.
  for (const file of ["SKILL.md", ...readdirSync(join(root, "skills/factory-coordinator/references")).map((f) => `references/${f}`)]) {
    const body = coordinatorFile(file);
    for (const trap of [/\b(?:ln -s|symlink|link)\b[^.\n]*node_modules/i, /share(?:d)? (?:one|a single) `?node_modules/i, /reuse[^.\n]*node_modules/i]) {
      for (const line of body.split("\n")) {
        if (trap.test(line) && !/never linked/.test(line) && !/matches folders, not links/.test(line)) {
          assert.fail(`${file} holds the trap's wording: ${line}`);
        }
      }
    }
  }
});

test("parallel.md: full suites of parallel tasks one at a time; builders run only the tests covering their change", () => {
  const text = coordinatorFile("references/parallel.md");
  for (const anchor of [
    "Full test suites of parallel tasks run one at a time on one machine (or within a small cap), while builders run only the test files covering their change.",
    "a load average of 60",
    "builders then edited shared tests' timing, out of scope",
    "A test failing outside a task's files is not that task's to change.",
  ]) {
    assert.ok(text.includes(anchor), `parallel.md doesn't say ${anchor}`);
  }
});

test("a parallel builder's brief limits it to the tests covering its change, as the builder role's exception allows", () => {
  const parallel = coordinatorFile("references/parallel.md");
  const anchor = "Every parallel builder's brief limits it to the test files covering its change, as the builder role allows in a parallel wave";
  assert.ok(parallel.includes(anchor), `parallel.md doesn't say ${anchor}`);
  const role = readFileSync(join(root, "roles/builder.md"), "utf8");
  for (const exception of [
    "in a parallel wave, your brief may limit you to the test files covering your change; the full suite is then run separately, one at a time",
    "unless your brief limits you to the tests covering your change, as step 3 of Your job says",
  ]) {
    assert.ok(role.includes(exception), `roles/builder.md doesn't say ${exception}`);
  }
  const rebuild = coordinatorFile("references/milestones.md")
    .split("\n")
    .find((line) => line.includes("**Its brief** is the task's own brief as before"));
  assert.ok(
    rebuild?.includes("then run the full suite, or, in a parallel wave, only the test files covering its change when the brief limits it so, as the builder role allows"),
    `milestones.md's rebuild brief doesn't say what the builder role says: ${rebuild}`,
  );
});

test("factory-merge --main's not-on-main and the reserved main-branch names are named, with what to do", () => {
  const runs = coordinatorFile("references/runs.md");
  for (const anchor of [
    "| `factory-merge` | `not-on-main` | The main checkout isn't on the main branch: tell the owner, who switches it back, and wait. |",
    "a `main-branch` whose first component, case-folded, is `factory`, `spike` or `work`",
  ]) {
    assert.ok(runs.includes(anchor), `runs.md doesn't say ${anchor}`);
  }
});

test("a second coordinator session is read-only, and takes the lease when the owner says the other is gone", () => {
  const body = coordinatorFile("SKILL.md");
  for (const anchor of ["this session is read-only", "factory-briefing --take-lease", "lease taken"]) {
    assert.ok(body.includes(anchor), `the coordinator skill doesn't say ${anchor}`);
  }
  // The step comes before the start-up's reading of where things stand.
  assert.ok(body.indexOf("this session is read-only") < body.indexOf("Read where things stand"));
});

test("the coordinator stops at the briefing's upgrade line: a dry run at pending, the owner's install or revert at newer", () => {
  const body = coordinatorFile("SKILL.md");
  const tools = body.split("\n").find((line) => line.startsWith("The factory's tools ("));
  assert.ok(tools?.includes("`factory-upgrade`"), "the tools line doesn't name factory-upgrade");
  for (const anchor of ["factory-upgrade --dry-run", "install that version or a newer one", "git revert"]) {
    assert.ok(body.includes(anchor), `the coordinator skill doesn't say ${anchor}`);
  }
  // At start-up: after the briefing is read, before the runs it lists are handled.
  const at = body.indexOf("factory-upgrade --dry-run");
  assert.ok(body.indexOf("Read where things stand") < at && at < body.indexOf("Handle every run the briefing lists"));
});

test("SKILL.md's tools line names factory-plan, which reads a plan's tasks (PF22)", () => {
  const tools = coordinatorFile("SKILL.md")
    .split("\n")
    .find((line) => line.startsWith("The factory's tools ("));
  assert.ok(tools?.includes("`factory-plan`"), "the tools line doesn't name factory-plan");
});

test("SKILL.md's tools line names factory-tally, which counts a decision board's votes (PF22)", () => {
  const tools = coordinatorFile("SKILL.md")
    .split("\n")
    .find((line) => line.startsWith("The factory's tools ("));
  assert.ok(tools?.includes("`factory-tally`"), "the tools line doesn't name factory-tally");
});

test("SKILL.md's tools line names factory-branch, and the skill makes work branches with it, never a raw switch -c", () => {
  const tools = coordinatorFile("SKILL.md")
    .split("\n")
    .find((line) => line.startsWith("The factory's tools ("));
  assert.ok(tools?.includes("`factory-branch`"), "the tools line doesn't name factory-branch");
  for (const rel of ["references/design-phase.md", "references/small-work.md"]) {
    const blocks = fencedBlocks(coordinatorFile(rel), "sh").map((b) => b.body);
    assert.ok(
      blocks.some((b) => b.split("\n").some((line) => line.trim() === "factory-branch <slug>")),
      `${rel} has no sh line factory-branch <slug>`,
    );
  }
  const references = readdirSync(join(root, COORDINATOR, "references")).map((f) => `references/${f}`);
  for (const rel of ["SKILL.md", ...references]) {
    for (const block of fencedBlocks(coordinatorFile(rel), "sh")) {
      assert.ok(!/\bswitch -c\b/.test(block.body), `${rel} still makes a branch with switch -c`);
    }
  }
});

test("SKILL.md's tools line names factory-land, and the skill lands work with it, never a raw merge --ff-only", () => {
  const tools = coordinatorFile("SKILL.md")
    .split("\n")
    .find((line) => line.startsWith("The factory's tools ("));
  assert.ok(tools?.includes("`factory-land`"), "the tools line doesn't name factory-land");
  for (const [rel, line] of [
    ["references/final-and-merge.md", "factory-land <slug>"],
    ["references/onboarding.md", "factory-land onboarding"],
  ] as const) {
    const blocks = fencedBlocks(coordinatorFile(rel), "sh").map((b) => b.body);
    assert.ok(
      blocks.some((b) => b.split("\n").some((l) => l.trim() === line)),
      `${rel} has no sh line ${line}`,
    );
  }
  const references = readdirSync(join(root, COORDINATOR, "references")).map((f) => `references/${f}`);
  for (const rel of ["SKILL.md", ...references]) {
    for (const block of fencedBlocks(coordinatorFile(rel), "sh")) {
      assert.ok(!/\bmerge --ff-only\b/.test(block.body), `${rel} still lands with merge --ff-only`);
    }
  }
});

test("SKILL.md's tools line names factory-push, and the skill pushes with it, never a raw git push", () => {
  const tools = coordinatorFile("SKILL.md")
    .split("\n")
    .find((line) => line.startsWith("The factory's tools ("));
  assert.ok(tools?.includes("`factory-push`"), "the tools line doesn't name factory-push");
  const blocks = fencedBlocks(coordinatorFile("references/final-and-merge.md"), "sh").map((b) => b.body);
  assert.ok(
    blocks.some((b) => b.split("\n").some((l) => l.trim() === "factory-push")),
    "final-and-merge.md has no sh line factory-push",
  );
  const references = readdirSync(join(root, COORDINATOR, "references")).map((f) => `references/${f}`);
  for (const rel of ["SKILL.md", ...references]) {
    for (const block of fencedBlocks(coordinatorFile(rel), "sh")) {
      assert.ok(!/\bgit\b[^\n]*\bpush\b/.test(block.body), `${rel} still pushes with git push`);
    }
  }
});

test("SKILL.md's tools line names factory-deploy, and final-and-merge.md deploys with it, with no argument", () => {
  const tools = coordinatorFile("SKILL.md")
    .split("\n")
    .find((line) => line.startsWith("The factory's tools ("));
  assert.ok(tools?.includes("`factory-deploy`"), "the tools line doesn't name factory-deploy");
  const blocks = fencedBlocks(coordinatorFile("references/final-and-merge.md"), "sh").map((b) => b.body);
  assert.ok(
    blocks.some((b) => b.split("\n").some((l) => l.trim() === "factory-deploy")),
    "final-and-merge.md has no sh line factory-deploy",
  );
});

test("the coordinator's references for runs, briefs and the ledger exist and are linked from SKILL.md", () => {
  const body = coordinatorFile("SKILL.md");
  for (const ref of ["runs.md", "briefs.md", "ledger.md"]) {
    coordinatorFile(`references/${ref}`);
    assert.ok(body.includes(`](references/${ref})`), `SKILL.md doesn't link references/${ref}`);
  }
});

/** The lifecycle references, each with words it must hold (plan Tasks 18 and 19). */
const LIFECYCLE: [ref: string, anchors: string[]][] = [
  // The 0.5.0 references (spec 9); their rulings are pinned in test/skill-bar.test.ts.
  ["quality-bar.md", ["## The standard", "## The lanes", "## Waivers", "## Severities and triage"]],
  ["memory.md", ["## The kinds and sources", "## Clearance", "## What memory can't do"]],
  ["supervision.md", ["## A silent run", "## Budgets", "## Steering", "## Continuing", "## The reserve"]],
  [
    "design-phase.md",
    [
      "brainstorming",
      "docs: <slug> design",
      "factory-guard <base>..work/<slug>",
      "promoted <sha7>",
      "security.review-designs",
      "scenarios.depth: none",
      "scenario-format",
      "gates.design",
      "gates.scenarios",
      "gates.plan",
      "gates.intent",
      "reviews/design/<run-id>-<role>.md",
      "[onboarding.md](onboarding.md)",
      "factory-guard --base-words <main-branch>",
      "cp runs/<run-id>/output/scenarios-existing.md scenarios/<milestone>-existing.md",
      "outside the scope",
      "[base words]",
      "factory-config get budget.design-lines",
      "factory-config get budget.plan-lines",
      "factory-config get budget.review-rounds",
      "wc -l <",
      "keep every decision, drop the rest",
      "isn't a new round",
      "the security reviewer's included",
      // The size of each piece of work, and a stale current-system document (spec 6.1, 7.4).
      "intake.default-size",
      "git -C <repo> log --no-merges",
      // Guard hits in one place, the intake's words, the scenario writer's base and the last round
      // (spec 12.2, 4.2, 6.6, 6.5): the hit-handling anchors moved to guard-hits.md (PF7).
      "[guard-hits.md](guard-hits.md)",
      "factory-guard --words briefs/<slug>-design.md",
      "the design's promotion commit",
      "factory-run scenario-writer --brief <brief> --base <base> --milestone <milestone> --work <slug> --input scenarios/M1.md",
      "a major decision's route at the factory's level ([decisions.md](decisions.md))",
      "with every open finding",
      "doesn't count toward `budget.review-rounds`",
      // A new project's toolchain probe, before the first design (spec 10, R93).
      "factory-run builder --brief briefs/<slug>-toolchain.md --base <main-branch> --work <slug>",
      "briefs/<slug>-toolchain.md",
      // The probe's run id, ledgered, so a later session's design and plan briefs find its report (Task 22's review).
      "toolchain: <run-id>",
      // At autonomous, an intent question the sources don't answer goes by its class, and a slug is
      // never the name the metrics give runs with no work (Task 29; Task 24's review).
      "goes to the board",
      "a minor one is yours, as a decision",
      "never `unrecorded`",
    ],
  ],
  [
    "milestones.md",
    [
      "factory-merge <run-id>",
      "git cherry-pick -n",
      "stays at `max`",
      "fix-rounds.cap",
      "parallel.builders",
      "factory-metrics --milestone <milestone>",
      "gates.milestone-summary",
      "reviews/<m>/<run-id>-<role>.md",
      "earlier-ARCH.md",
      "this is a re-run",
      "not-descendant",
      "--input scenarios/<milestone>-existing.md",
      "a regression",
      "never get the base re-run",
      "the baseline's gaps",
      "the main branch's list also holds",
      // Guard hits in one place (spec 12.2, PF7), the cap by size (PF23), a flaky test (spec 6.8).
      "[guard-hits.md](guard-hits.md)",
      "(3 at `size: small`, 5 otherwise: `factory-config get fix-rounds.cap`)",
      "briefs/<milestone>-T<n>-builder.md",
      "`Flaky`",
      "a deferred finding",
      // Host-only checks at each summary (spec 10), and a flaky test at the task's level (Task 21's review).
      "Host-only checks",
      "in a worker's report for the task",
      // Worker time in the metrics row (spec 9.1), and every run names its piece of work.
      "worker time",
      "--work <slug>",
      // The summary lists the decisions since the last one, and a scope window on the milestone ends there (Task 29).
      "the decisions made since the last summary",
      "A scope window on this milestone ends here, with its digest",
    ],
  ],
  [
    "final-and-merge.md",
    [
      "factory-land <slug>",
      "gates.merge",
      "push.remote",
      "reviews/final/<run-id>-<role>.md",
      "don't delete it yourself",
      "git -C <repo> branch -d <names>",
      "this is a re-review",
      "escaped bug",
      "nothing to fix",
      "apart from the baseline's tests",
      "ran at the baseline and now can't",
      "factory-guard --base-words <main-branch>",
      "the main branch's list also holds",
      "git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> diff <main-branch>...work/<slug> -- <promote.design-dir>/current-system.md",
      "An entry the work added or reworded isn't baseline",
      // Base words at each merge, and a flaky test at the merge gate (spec 12.1, 6.8).
      "`Flaky`",
      "one line of the end-of-work message",
      // Host-only checks before a merge (spec 10); the flaky ruling's fix task and who decides it,
      // and when the base words are listed (Task 21's review).
      "Host-only checks",
      "a new suite run",
      "at `owner`, the owner decides",
      "at onboarding (or a re-survey)",
      // The end-of-work message: the work's runs and worker time, and what waits on the owner (spec 9.1, 9.4).
      "factory-metrics --work <slug>",
      "factory-run --leftovers",
      // A host-only check never runs in the sandbox, so the gate and the floor exempt it (Task 22's review).
      "the ones the repo's `CLAUDE.md` lists at the head being merged",
      "apart from the baseline's tests and the host-only checks",
      // The push: factory-push, without asking only at the coordinator's merge gate (Task 35).
      "factory-push",
      "`public-remote`",
      "`visibility-unknown`",
      "`push-rejected`",
      "`no-such-remote`",
      // The local deploy: factory-deploy after a landing, without asking only at the coordinator's merge gate (Task 36).
      "factory-deploy",
      "`deploy-unapproved`",
      "`no-local-deploy`",
      "`deploy-failed`",
      "A deploy to production or anything public goes to the owner, at every level",
      // The end-of-work message's decisions, with the digest first (R76, Task 29).
      "- **Decisions:**",
      "The rest: grep -E ' D[0-9]{4} ' ledger/rulings.md",
      "minor: <n> by the coordinator, <m> by the owner",
    ],
  ],
  [
    // One reference for guard hits (spec 12.2): the anchors design-phase.md and milestones.md held (PF7).
    "guard-hits.md",
    [
      "at a promotion",
      "at a scenario check",
      "at a task's merge",
      "scenario-in-base",
      "report-text",
      "scenario-format",
      "`guard-value`",
      "`scenario-id`",
      "`scenario-text`",
      "rewriting that branch's history",
      "the owner's yes before the edit",
      "a leak",
      "with no run going",
      "to `scenarios/<m>.md` again",
      "not at the range's base",
      "[base words]",
      // Task 10's review: a report whose base can't be read keeps every quote of it, silently.
      "couldn't read the report's base",
      // Onboarding's promotion is two commits (Task 21's review).
      "two commits",
      "an amend reaches only the last",
    ],
  ],
  [
    "learning.md",
    [
      "factory-config check",
      "tentative",
      "factory-changes.md",
      "`prototype`",
      "`tool`",
      "`product`",
      "`critical`",
      "guard.extra-phrases: privacy reviewer; PRVX",
      "`PRVX-<m>-<n>`",
      "separated by `;`",
      "`kind: builder`",
      "the test kinds and stand-ins",
      "one open and one hidden",
      "unless the owner's profile pins",
      "Commit any pending work",
      "A change of `scope`",
      "A change of `size`",
      "budget.review-rounds",
      // The intake's words, proposed in the factory's design (spec 4.2).
      "factory-guard --words",
      // The toolchain probe's findings: a cache that persists, and a product only a simulator runs (spec 10).
      "sandbox.writable",
      "A per-run cache is preferred",
      "command-line harness",
      // A raise of the time cap is the owner's (R94), and the factory's design states a rough cost (spec 9.1, R75).
      "timeout.minutes",
      "5 runs, plus 2 per fix round",
      // The remote proposed once, at the factory's design, and the owner's list of private ones (Task 35).
      "push.private-remotes",
      "gh repo view",
      // The local deploy block, approved by the owner in their profile, by its hash (Task 36).
      "deploy.local.approved",
      "## Local deploy",
      // The new level names, and a window toward less involvement and a change of board.size are the owner's (R94).
      "all-decisions",
      "board.size",
      "a window toward less involvement",
      "a window toward more involvement",
      "add the decision boards",
    ],
  ],
  [
    "onboarding.md",
    [
      "onboarding: survey the existing code",
      "git -C <repo> worktree add -b work/onboarding ~/.factory-worktrees/<project>/integration <main-branch>",
      "proposals/onboarding/current-system-v1.md",
      "proposals/onboarding/conventions-v1.md",
      "this is a survey review",
      "survey1",
      "factory-guard --base-words <base>",
      "docs: current system",
      "docs: conventions",
      "factory-guard <base>..work/onboarding",
      "factory-land onboarding",
      "don't delete it yourself",
      "resurvey<yyyymmdd>",
      "git -C <repo> ls-files",
      "2,000",
      "scope:",
      "whatever `gates.design` says",
      "whatever `size` says",
      // Onboarding by the repo's size (spec 7.2, R74), a scope set at setup (spec 7.3), and the
      // baseline as the toolchain probe (spec 10).
      "this repo is small",
      "200",
      "1,999",
      "factory-config get scope",
      "check the toolchain",
      "## Toolchain",
    ],
  ],
  [
    // The light lane for small work after the first merge (spec 6.1).
    "small-work.md",
    [
      "factory-config get intake.default-size",
      "write a change note",
      "--work <slug>",
      "five runs",
      "propose `medium`",
      "onboarding's landing doesn't count",
      // Task 20's review: the first merge's grep, a re-survey, the `Not small:` path, the push.
      "grep -nE 'merge: work/[a-z0-9]+ fast-forwarded' ledger/progress.md",
      "a re-survey's landing doesn't count",
      "change-v<n>: rejected (not small)",
      "A push",
      "factory-run builder --brief briefs/<slug>-suite.md",
      // The light lane's row counts its runs with factory-metrics (Task 20's review, Task 23).
      "factory-metrics --work <slug>",
    ],
  ],
  [
    // Changing course: a live run, an amended design, a dropped milestone, a stopped or paused piece of work (spec 9.2).
    "changing-course.md",
    [
      "factory-run --stop <run-id>",
      "docs: <slug> design, amended",
      "scenarios-dropped/",
      "factory-plan check",
      "stopped",
    ],
  ],
  [
    // Decisions: the levels, what makes one major, windows, the board, the log and the digest (spec 13).
    "decisions.md",
    [
      "all-decisions",
      "major-decisions",
      "When unsure, it is major",
      // At autonomous, an intent question the sources don't answer goes by its class (Task 29's review).
      "The rest go by their class: a minor one is yours, as a decision",
      "autonomy-window",
      "factory-config get board.size",
      // Each seat has its own copy of the brief, so its notes are its own (Task 33 fix 2).
      "briefs/decision-<decision-id>-<seat>.md",
      "the same brief body and the same inputs",
      "reviews/decisions/<decision-id>/",
      "factory-tally reviews/decisions/<decision-id>/tally.md",
      "replaces D<NNNN>",
      // The finding's id after D<NNNN> on a board that took several, and the reads that allow it (Task 28's re-review).
      "grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?major ' ledger/rulings.md",
      "grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?[a-z]+ board: ' ledger/rulings.md",
      "D0007 ARCH-M2-3 major board:",
      // A board's brief is in git from its framing, while its folder is still empty (Task 28's re-review).
      "ls briefs/ | grep -oE 'decision-D[0-9]{4}'",
      // The cost if wrong first, and the two gates that stay the coordinator's at autonomous (spec 13.2).
      "Write the cost if wrong first",
      "`gates.scenarios` and `gates.merge`",
      // A window toward less involvement is the owner's (R94), and a scope window ends with its file (PF4).
      "the owner's alone",
      "rm <workspace>/autonomy-window",
      // Round 2's brief repeats round 1's words, so the guard drops a report's restatement (PF12).
      "briefs/decision-<decision-id>-<seat>-r2.md",
      "repeats round 1's question and options word for word",
      // An added option forces round 2 and gets a label of its own (Tasks 26 and 27).
      "An option added in round 1 forces round 2, even after a unanimous round 1",
      "a label of its own",
      "Never count the votes for two added options as one",
      // Which round's undo ranks go into tally.md (Task 27's review).
      "round 2's undo ranks whenever there was a round 2",
      "round 1's only when round 1 was unanimous and added no option",
      "reviews/decisions/<decision-id>/<run-id>-<role>.md",
      // Task 28's review: the tie-break's sum, a round-2 run paired with its seat, a fixed relabelling
      // order, and reopening one finding of a board that took several.
      "the lowest sum of the architecture seats' undo ranks",
      "as `r0047 board-risk continues r0043`",
      "in order of the round-1 run id of the seat that added it",
      "`replaces D0007 ARCH-M2-3`",
      "each with its finding's id and tally",
      "never takes a floor item",
      "question to the owner",
      // The digest (R76).
      "minor: <n> by the coordinator, <m> by the owner",
      "board: <r> runs, <h>h<mm>m worker time",
      "The rest: grep -E ' D[0-9]{4} ' ledger/rulings.md",
    ],
  ],
];

/** What learning.md no longer says (Task 19 fix round 1): the old model rule, a one-step raise, the old id prefix. */
const LEARNING_GONE = ["Any model change", "one step", "PRIV-"];

test("learning.md lets raises follow autonomy, with no step limit, and gives hidden reviewers a made-up id prefix", () => {
  const text = coordinatorFile("references/learning.md");
  for (const gone of LEARNING_GONE) assert.equal(text.includes(gone), false, `learning.md still says ${gone}`);
  const anchors = ["Raising a model or an effort", "Lowering a model or an effort", "never puts `fable` on a role of `kind: builder`"];
  for (const anchor of anchors) {
    assert.ok(text.includes(anchor), `learning.md doesn't say ${anchor}`);
  }
});

test("the model rule says only the owner's waiver lowers a model, and a raise is a small change (Task 37 fix round 1; spec 9)", () => {
  const link = "[learning.md]";
  const skill = coordinatorFile("SKILL.md");
  for (const anchor of ["Only the owner's waiver, for one work, lowers a model or an effort", "a raise is a small change", `${link}(references/learning.md)`]) {
    assert.ok(skill.includes(anchor), `SKILL.md doesn't say ${anchor}`);
  }
  const runs = coordinatorFile("references/runs.md");
  assert.ok(runs.includes("Never lower a model on your own"), "runs.md doesn't say to never lower a model");
  assert.ok(runs.includes("A raise for a task that needs it is a small change"), "runs.md doesn't say a raise is a small change");
  assert.ok(runs.includes("Never a raise to get round a usage limit"), "runs.md lets a raise get round a usage limit");
  assert.ok(
    coordinatorFile("SKILL.md").includes("for a task that needs it, never to get round a usage limit"),
    "SKILL.md lets a raise get round a usage limit",
  );
  const readme = readRepo("README.md");
  for (const anchor of ["only you do, with a line in your profile", "A raise, as a hard task's builder moved to Opus, is a small change"]) {
    assert.ok(readme.includes(anchor), `the README doesn't say ${anchor}`);
  }
  for (const text of [skill, runs, readme]) assert.equal(text.includes("Never change a model"), false);
});

test("runs.md caps builders by kind, and limits the shared-text rule to an open role and a hidden one", () => {
  const text = coordinatorFile("references/runs.md");
  for (const anchor of ["`kind: builder`", "an open role and a hidden role"]) {
    assert.ok(text.includes(anchor), `runs.md doesn't say ${anchor}`);
  }
  assert.equal(text.includes("counts builder and stand-in-builder runs"), false, "runs.md still caps builders by name");
});

/** The controller's ruling on the owner's own commit on the work branch (Task 20, fix round 1). */
const OWNER_COMMIT =
  "The owner's own commit on the work branch is a step without a run: ledger it with its sha. It is a change " +
  "like any other: the milestone's checks at the new head cover it, it gets no task review of its own, and a " +
  "finding against it is triaged like any other. It is `ask the owner` only when the owner said the change is a " +
  "decision of theirs.";

test("milestones.md says how the owner's own commit on the work branch is handled", () => {
  assert.ok(coordinatorFile("references/milestones.md").includes(OWNER_COMMIT));
});

test("a rebuilt branch's old run is ledgered as replaced, so the trial's check can tell it is parked", () => {
  assert.ok(
    coordinatorFile("references/milestones.md").includes(
      "ledger the rebuild's start as `<run-id> replaced by <run-id>`, naming the old branch's latest run",
    ),
  );
});

test("a board's folder is made at its framing, so no later decision takes its id while it runs (Task 28's review)", () => {
  const text = coordinatorFile("references/decisions.md");
  const framing = text.indexOf("### 1. The framing");
  const round1 = text.indexOf("### 2. Round 1");
  const made = text.indexOf("mkdir -p reviews/decisions/<decision-id>");
  assert.ok(framing >= 0 && round1 > framing, "decisions.md has no framing step before round 1");
  assert.ok(framing < made && made < round1, "the board's folder isn't made at its framing");
  assert.equal(text.split("mkdir -p reviews/decisions/<decision-id>").length, 2, "the folder is made more than once");
  assert.ok(text.includes("which each board makes at its framing"), "the id's reading doesn't count a board just framed");
});

test("the board's brief and runs, the new level names, and the digest in the end-of-work message (Task 29)", () => {
  const briefs = coordinatorFile("references/briefs.md");
  for (const anchor of [
    "## The decision board",
    "briefs/decision-<decision-id>-<seat>.md",
    "the same brief body and the same inputs",
    // PF12: round 2's brief repeats round 1's words, so the guard drops a report's restatement of them.
    "briefs/decision-<decision-id>-<seat>-r2.md",
    // Task 33 fix 2: each seat's copy gets that seat's notes, since every seat starts at once.
    "factory-memory brief --role board-<seat> --work <slug> --tags <tags> --append briefs/decision-<decision-id>-<seat>.md",
    "repeats round 1's question and options word for word",
    // 0.5.0: the seats' notes come from the memory, never preferences.md (spec 9).
    "`--role board-<seat>`",
  ]) {
    assert.ok(briefs.includes(anchor), `briefs.md doesn't say ${anchor}`);
  }
  // Task 24's review: a later reviewer's brief names an amendment's commit, and the amended text rules.
  for (const section of ["## The milestone checks", "## The verifier", "## The other roles"]) {
    assert.ok(
      sectionOf(briefs, section).includes("the amended text is the source of truth"),
      `briefs.md's ${section} doesn't name an amendment`,
    );
  }

  // Task 33 fix 2: one shared file can't hold each seat's own notes at once.
  for (const name of ["briefs.md", "decisions.md", "runs.md"]) {
    const text = coordinatorFile(`references/${name}`);
    assert.ok(!text.includes("briefs/decision-<decision-id>.md"), `${name} still names one shared board brief`);
    assert.ok(!text.includes("briefs/decision-<decision-id>-r2.md"), `${name} still names one shared round-2 brief`);
  }

  const runs = coordinatorFile("references/runs.md");
  for (const anchor of [
    "factory-run board-product --brief briefs/decision-<decision-id>-product.md --base work/<slug> --work <slug>\n",
    "factory-run board-risk --brief briefs/decision-<decision-id>-risk.md --base work/<slug> --work <slug> --model opus --effort xhigh\n",
    "every seat's run adds `--milestone <milestone>`",
    "  - decision board seats:",
    // Task 24's review: after a timeout, the line goes into the brief whether the role commits or not.
    "**After a timeout,** the brief also carries",
  ]) {
    assert.ok(runs.includes(anchor), `runs.md doesn't say ${anchor}`);
  }

  const learning = coordinatorFile("references/learning.md");
  for (const gone of ["at `guided`", "at `balanced`", "`autonomy: balanced`"]) {
    assert.equal(learning.includes(gone), false, `learning.md still says ${gone}`);
  }
  const from = learning.indexOf("**Always the owner");
  const to = learning.indexOf("**Small changes follow");
  assert.ok(from >= 0 && to > from, "learning.md has no Always the owner list before its small changes");
  const always = learning.slice(from, to);
  assert.match(
    always,
    /^- \*\*A change of `board\.size`/m,
    "learning.md's Always the owner list has no board.size entry",
  );
  assert.ok(always.includes("a window toward less involvement"), "learning.md's Always the owner list has no window");

  const end = sectionOf(coordinatorFile("references/final-and-merge.md"), "## The end-of-work message");
  assert.equal(end.includes("Rulings I made"), false, "the end-of-work message still lists rulings");
  const digest = end.indexOf("D<NNNN> major <who>: <what>");
  assert.ok(
    digest >= 0 && digest < end.indexOf("The rest: grep -E"),
    "the end-of-work message's digest isn't R76's lines",
  );

  // A multi-finding board's line puts the finding's id after D<NNNN> (Task 28's re-review).
  assert.ok(
    coordinatorFile("references/ledger.md").includes("D0007 ARCH-M2-3 major board:"),
    "ledger.md has no finding id after D<NNNN>",
  );
  // Task 22: a small repo's onboarding has no survey review.
  assert.ok(
    coordinatorFile("SKILL.md").includes("its review, at medium and large"),
    "SKILL.md's onboarding row reviews every survey",
  );
});

test("the coordinator's lifecycle references exist, are linked from SKILL.md, and say what the plan asks", () => {
  const body = coordinatorFile("SKILL.md");
  assert.ok(body.includes("| Onboarding |"), "SKILL.md's lifecycle map has no Onboarding row");
  assert.ok(body.includes("| Small work |"), "SKILL.md's lifecycle map has no Small work row");
  for (const [ref, anchors] of LIFECYCLE) {
    const text = coordinatorFile(`references/${ref}`);
    assert.ok(body.includes(`](references/${ref})`), `SKILL.md doesn't link references/${ref}`);
    for (const anchor of anchors) assert.ok(text.includes(anchor), `${ref} doesn't say ${anchor}`);
  }
});

test("onboarding leaves the owner's checkout free while runs go, and a flaky test is a task's, not a fix round's", () => {
  const onboarding = coordinatorFile("references/onboarding.md");
  for (const gone of ["leave this checkout as it is", "main-checkout-changed"]) {
    assert.equal(onboarding.includes(gone), false, `onboarding.md still says ${gone}`);
  }
  const milestones = coordinatorFile("references/milestones.md");
  const fixRounds = milestones.slice(milestones.indexOf("3. **Fix rounds,**"), milestones.indexOf("4. **At the cap,**"));
  assert.ok(fixRounds.length > 0, "milestones.md has no step 3 for fix rounds");
  assert.equal(fixRounds.includes("`Flaky`"), false, "milestones.md still puts a flaky test under the fix rounds");
});

test("runs.md starts onboarding's runs and the verifier's re-run at a milestone's base", () => {
  const text = coordinatorFile("references/runs.md");
  for (const anchor of [
    "factory-run builder --brief briefs/onboarding-baseline.md --base <base>",
    "--input scenarios/<milestone>-existing.md",
  ]) {
    assert.ok(text.includes(anchor), `runs.md doesn't say ${anchor}`);
  }
});

test("runs.md records the owner's edits in their main checkout, and only its git config and hooks exit 2", () => {
  const text = coordinatorFile("references/runs.md");
  assert.ok(text.includes("`mainCheckout: changed`"), "runs.md doesn't say `mainCheckout: changed`");
  assert.equal(
    text.split("\n").some((l) => l.startsWith("- `main-checkout-changed` (or ")),
    false,
    "runs.md still says a changed HEAD, branch or status exits 2",
  );
  assert.ok(text.includes("`main-checkout-changed:.git/<path>`"), "runs.md no longer says the git config and hooks exit 2");
});

test("runs.md answers NEEDS_CONTEXT with a fresh run, and a restart keeps one continue line", () => {
  const text = coordinatorFile("references/runs.md");
  for (const anchor of ["ends `done`", "replace that line"]) {
    assert.ok(text.includes(anchor), `runs.md doesn't say ${anchor}`);
  }
});

test("the scenario writer's brief names the design, never the plan", () => {
  const line = coordinatorFile("references/briefs.md")
    .split("\n")
    .find((l) => l.startsWith("- **Scenario writer:**"));
  assert.ok(line !== undefined, "briefs.md has no scenario writer line");
  assert.ok(line.includes("design"), "briefs.md's scenario writer line doesn't name the design");
  // What it carries comes before the line's "Never …", which may name the plan as what it leaves out.
  const carries = line.split("Never")[0] ?? "";
  assert.equal(/\bplan\b/.test(carries), false, "briefs.md's scenario writer line still gives the plan");
  assert.ok(line.includes("Never the plan"), "briefs.md doesn't say the plan stays out");
  const scenarios = coordinatorFile("references/design-phase.md").split("## Scenarios")[1] ?? "";
  assert.equal(/design and plan paths|the plan's path\./.test(scenarios), false, "design-phase.md still briefs the plan");
  assert.ok(scenarios.includes("Never the plan's path"), "design-phase.md doesn't say the plan stays out");
});

test("the earlier-findings files' summary lines never go into a brief", () => {
  for (const rel of ["references/ledger.md", "references/briefs.md"]) {
    assert.ok(coordinatorFile(rel).includes("never reuse"), `${rel} doesn't say the summaries are never reused`);
  }
});

test("every relative link in skills/ resolves", () => {
  const broken: string[] = [];
  for (const file of markdownFiles("skills")) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = (m[1] ?? "").split("#")[0] ?? "";
      if (target === "" || /^[a-z]+:/i.test(target)) continue;
      if (!existsSync(resolve(dirname(file), target))) broken.push(`${relative(root, file)}: ${m[1] ?? ""}`);
    }
  }
  assert.deepEqual(broken, []);
});

/**
 * The wording each mode of a role is triggered by, as the role prompts expect it: briefs.md must
 * say it, and the role file must still answer to it.
 */
const MODE_WORDING: [role: string, phrase: string][] = [
  ["builder", "lists findings from a review of your earlier work"],
  ["builder", "continue from your branch"],
  ["task-reviewer", "this is a re-review"],
  ["architecture-reviewer", "this is a re-review"],
  ["security-reviewer", "this is a re-review"],
  ["design-reviewer", "this is a re-review"],
  ["final-reviewer", "this is a re-review"],
  ["verifier", "this is a re-run"],
  ["architect", "revise"],
  ["scenario-writer", "revise"],
  ["architect", "survey the code as it is"],
  ["design-reviewer", "this is a survey review"],
  ["architect", "keep every decision, drop the rest"],
  ["architect", "write a change note"],
  ["builder", "check the toolchain"],
];

test("briefs.md says how a brief is made: factory-plan, the modes' wording, and what never goes in", () => {
  const text = coordinatorFile("references/briefs.md");
  const anchors = ["factory-plan check proposals/<slug>/plan-v<n>.md", "factory-plan task --work <slug> <n> --out briefs/"];
  anchors.push("FIX_BASE", "BASE", "HEAD", "Global Constraints", "proposals/");
  anchors.push("## Onboarding", "first error line", "current-system.md");
  anchors.push("## The toolchain check", "refused by the sandbox", "needs a service outside the sandbox");
  for (const anchor of anchors) {
    assert.ok(text.includes(anchor), `briefs.md doesn't say ${anchor}`);
  }
  for (const [role, phrase] of MODE_WORDING) {
    assert.ok(text.includes(phrase), `briefs.md doesn't give the wording "${phrase}"`);
    const prompt = readFileSync(join(root, "roles", `${role}.md`), "utf8");
    assert.ok(prompt.includes(phrase), `roles/${role}.md no longer answers to "${phrase}"`);
  }
});

test("the coordinator reads a plan with factory-plan: each version before its review, and each task's text", () => {
  const design = coordinatorFile("references/design-phase.md").split("## Plan")[1]?.split("## Scenarios")[0] ?? "";
  const check = "factory-plan check proposals/<slug>/plan-v<n>.md";
  assert.ok(design.includes(check), "design-phase.md doesn't check each plan version");
  const milestones = coordinatorFile("references/milestones.md");
  for (const anchor of [
    "factory-plan check proposals/<slug>/plan-v<n>.md",
    "factory-plan task --work <slug> <n> --out briefs/<milestone>-T<n>-task.md",
  ]) {
    assert.ok(milestones.includes(anchor), `milestones.md doesn't say ${anchor}`);
  }
  for (const rel of ["references/briefs.md", "references/milestones.md"]) {
    const text = coordinatorFile(rel);
    assert.equal(/task-brief|<superpowers>/.test(text), false, `${rel} still names superpowers' task-brief`);
  }
  // Task 12's review: where a task's text ends, the cut against the check, and a check's revision.
  const briefs = coordinatorFile("references/briefs.md");
  assert.ok(briefs.includes("the next heading of level 3 or less, outside a fence"), "briefs.md misstates where a task ends");
  assert.ok(design.includes("the cut's included"), "design-phase.md doesn't check the cut's version");
  assert.equal(design.includes("before any check reads it"), false, "design-phase.md puts the plan's cut before the check");
});

/** The refusal codes runs.md explains: each is one the runner really has. */
const RUN_REFUSALS = [
  "brief-leak",
  "prompt-leak",
  "hidden-input",
  "input-outside",
  "reserved-path",
  "clearance-changed",
  "extends-self",
  "extends-missing",
  "extends-chain",
  "extends-hidden",
  "input-collision",
  "clone-exists",
  "run-exists",
  "branch-exists",
  "model-below-floor",
  "role-disabled",
  "bad-config",
  "parallel-cap",
  "lock-busy",
  "not-logged-in",
  "nested-sandbox",
  "spawn-failed",
  "no-result",
  "killed",
  "is-error",
  "collect-failed",
  "bad-bundle",
  "not-descendant",
  "worker-alive",
  "ancestor-claude-md",
  "scenario-format",
  "missing-brief",
  "bad-brief",
  "missing-input",
  "unreadable-input",
  "bad-base",
  "unknown-role",
  "bad-role",
  "workers-config-link",
  "workers-config-too-large",
  "run-live",
  "run-done",
  "already-handled",
  "unknown-run",
  "bad-run-record",
  "bad-plugin-manifest",
  "unknown-engine",
  "model-unmapped",
  "effort-unsupported",
  "engine-missing",
  "engine-logged-out",
  "engine-login-failed",
  "model-unavailable",
];

/** Every `.ts` file under src/, as one text. */
function sourceText(): string {
  const dir = join(root, "src");
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts"))
    .map((e) => readFileSync(join(e.parentPath, e.name), "utf8"))
    .join("\n");
}

test("runs.md covers the run states, the exit codes and the refusals, each as the code has it", () => {
  const text = coordinatorFile("references/runs.md");
  const src = sourceText();
  for (const code of RUN_REFUSALS) {
    assert.ok(src.includes(`"${code}"`), `src has no code ${code}: runs.md would name a code that doesn't exist`);
    assert.ok(text.includes(`\`${code}\``), `runs.md doesn't explain ${code}`);
  }
  for (const state of ["running", "done", "failed", "stopped-limit", "stopped"]) {
    assert.ok(text.includes(`\`${state}\``), `runs.md doesn't name the state ${state}`);
  }
  for (const exit of ["0", "1", "2", "3", "4", "64", "65", "75"]) {
    assert.ok(new RegExp(`^\\| ${exit} \\|`, "m").test(text), `runs.md's exit table has no row for ${exit}`);
  }
  for (const anchor of [
    "run.json",
    "STATUS:",
    "DONE_WITH_CONCERNS",
    "NEEDS_CONTEXT",
    "BLOCKED",
    "resetsAt",
    "--spike",
    "FACTORY_RUN=",
    "process gone",
    "pid unverified",
    "continue from your branch",
    "`runs/<id>/input/`",
  ]) {
    assert.ok(text.includes(anchor), `runs.md doesn't say ${anchor}`);
  }
});

test("runs.md says what follows a timeout, how a live run is stopped, and a model that isn't available", () => {
  const text = coordinatorFile("references/runs.md");
  for (const anchor of [
    // After a timeout (spec 5.1): the log's end, one continue run, then the owner.
    "log.jsonl",
    "a second timeout",
    "reason `timeout`",
    // Stopping a live run (spec 5.2): once, then wait (Task 7's review).
    "factory-run --stop <run-id>",
    "<run-id> stopped: <why>",
    "`run-not-live`",
    "Send it once",
    // The briefing's stuck runner (spec 5.1), and an account without Fable (spec 8.1).
    "running past its time limit",
    "engines.claude.fable: none",
    "Opus at `xhigh`",
    // The run folder's sandbox profiles (Task 5).
    "`profile.sb`",
    "`steps.sb`",
  ]) {
    assert.ok(text.includes(anchor), `runs.md doesn't say ${anchor}`);
  }
  assert.equal(text.includes("**`stopped`** (a signal, exit 4)"), false, "runs.md still says stopped is only a signal");
  const milestones = coordinatorFile("references/milestones.md");
  assert.equal(milestones.includes("total duration"), false, "milestones.md says total duration");
  for (const rel of ["references/final-and-merge.md", "references/onboarding.md"]) {
    const says = coordinatorFile(rel).includes("which every run checks");
    assert.equal(says, false, `${rel} says every run checks the main checkout`);
  }
});

test("runs.md says each engine's refusals and remedies, and that an engine's runs share its limit", () => {
  const text = coordinatorFile("references/runs.md");
  for (const anchor of [
    "since that engine's runs share the limit",
    "copilot-login",
    "roles.<role>.engine",
    "never ask for, read or relay a token",
    // C16 was never observed: a Copilot run that waits on a limit ends `timeout` (T13's review).
    // Only the session's own errors count: stderr.log carries the worker's tools' output (T20 fix 1, I2).
    "in its `session.error` events only",
    "The same words only in `stderr.log` are not a limit stop",
    // M2: a limit stop found after a timeout stays `timeout`, so no check-in picks it up.
    "Its record stays `timeout`, so no check-in restarts it",
    // I1: `--model` alone can be refused for the role's effort; only the settings-line form is the owner's.
    "From `--model` or `--effort`",
    "Take off the `--model` or `--effort` you added",
    "add instead an `--effort` its id takes",
    "Only the settings-line form goes to the owner",
    "take off a `--model` or `--effort` you added",
    // M1: the exact shape of a needs: command, its sources, and where the scrub note is.
    "with that one single-quoted path and nothing else",
    "never from a `bad-clone` line",
    "`factory-run: <id>: scrub-failed …`",
    // M4: check copilot-login checks the file's form only.
    "it checks the file's form only",
    // M5: an engine's fable line applies to its own roles.
    "every role on Fable on that engine",
    // M6: C10 says Copilot, or the shell, added the git entries.
    "git entries are added to the shell commands Copilot runs",
    // M3: never move a role on your own; asking the owner is allowed.
    "Asking the owner, who may move a role by hand, is allowed.",
    // C10 (T11's review): only Copilot's added git entries go, never every GIT_*.
    "never every `GIT_*`",
    // T16's final security re-check: a needs: command is shown, never run, and its path checked first.
    "`ls -ld`",
    "names exactly the run's own folder",
  ]) {
    assert.ok(text.includes(anchor), `runs.md doesn't say ${anchor}`);
  }
  assert.equal(text.includes("since all runs share the limit"), false, "runs.md still says all runs share the limit");
  for (const gone of [
    "From `--effort`, it is this code",
    "Copilot adds git entries of its own",
    "the session errors in `log.jsonl`, and `stderr.log`",
    "runs every role on Fable on Opus",
  ]) {
    assert.equal(text.includes(gone), false, `runs.md still says ${gone}`);
  }
  const clone = readFileSync(join(root, "src/run/clone.ts"), "utf8");
  assert.ok(clone.includes("which includes that path itself"), "clone.ts's takeClone comment still says the worker can't write there");
  assert.equal(clone.includes("in a folder the worker can't write"), false, "clone.ts still says the worker can't write the clone's folder");
});

test("learning.md: a role's engine is the owner's", () => {
  const learning = coordinatorFile("references/learning.md");
  const always = learning.slice(learning.indexOf("**Always the owner"), learning.indexOf("**Small changes follow"));
  for (const key of ["`engine`", "`roles.<role>.engine`"]) {
    assert.ok(always.includes(key), `learning.md's Always the owner list has no ${key}`);
  }
  assert.ok(
    always.includes("Never move a role to another engine on your own") && always.includes("Asking the owner, who may move a role by hand, is allowed."),
    "learning.md doesn't say a role is never moved on your own, and that asking the owner is allowed",
  );
  // The Claude-worker rule reaches an owner who says yes in a session, with C17's one PASS and its limits (T21; C17's result).
  assert.ok(
    always.includes("[Workers on Copilot](../../../README.md#workers-on-copilot) item 6") &&
      always.includes("keep no `copilot login` of their own on this Mac, because of the Claude workers, whatever C17 shows (README Workers on Copilot item 6)"),
    "learning.md's engine proposal doesn't name the README's Workers on Copilot item 6",
  );
  assert.ok(
    always.includes("C17 passed once, on 2026-12-01, on the plugin owner's Mac and Copilot CLI 1.0.117: one run, on that Mac and that Copilot version, and it shows nothing about Claude workers; the owner re-runs it after a Copilot CLI upgrade."),
    "learning.md's engine proposal doesn't give C17's one PASS with its limits",
  );
  assert.equal(always.includes("until they have run C17"), false, "learning.md still says C17 is to be run");
  assert.equal(always.includes("has been written"), false, "learning.md still says the C17 probe is to be written");
});

test("every factory-run of a role in the coordinator's references names its piece of work", () => {
  const files = ["SKILL.md", ...readdirSync(join(root, COORDINATOR, "references")).map((f) => `references/${f}`)];
  const failures: string[] = [];
  let checked = 0;
  for (const rel of files) {
    for (const block of fencedBlocks(coordinatorFile(rel), "sh")) {
      const lines = block.body.split("\n");
      for (let k = 0; k < lines.length; k++) {
        const n = block.first + k;
        let line = lines[k] ?? "";
        while (line.endsWith("\\") && k + 1 < lines.length) line = `${line.slice(0, -1)} ${lines[++k] ?? ""}`;
        for (const { words } of shellCommands(line)) {
          if (toolOf(words[0] ?? "") !== "factory-run" || (words[1] ?? "-").startsWith("-")) continue;
          checked++;
          const work = words[words.indexOf("--work") + 1];
          if (!words.includes("--work") || (work !== "<slug>" && work !== "onboarding")) {
            failures.push(`${COORDINATOR}/${rel}:${n}: ${words.join(" ")}`);
          }
        }
      }
    }
  }
  assert.deepEqual(failures, [], "factory-run lines without --work <slug> or --work onboarding");
  assert.ok(checked > 30, `only ${checked} factory-run lines checked`);
});

test("runs.md's brief-leak row no longer counts a scenario among the hidden checks' plainer names", () => {
  const row = coordinatorFile("references/runs.md")
    .split("\n")
    .find((line) => line.startsWith("| `brief-leak` |"));
  assert.ok(row !== undefined, "runs.md has no brief-leak row");
  assert.ok(row.includes("a plainer name of a hidden check (the verifier, a security"), "the plainer names have moved");
  assert.equal(row.includes("a scenario,"), false, "runs.md still names a scenario among the plainer names");
});

test("ledger.md gives every format the coordinator writes", () => {
  const text = coordinatorFile("references/ledger.md");
  for (const anchor of [
    "## 2026-11-22 15:04 — M1 T3: builder done\n- run: r0012 builder → factory/r0012 @ 1a2b3c4\n- result: DONE, 14/14 tests\n- next: task review of M1 T3 on factory/r0012\n",
    DECISION_FORMAT,
    // A board's line ends with its tally, and its folder holds the seats' reports and tally.md (spec 13.5).
    "— votes 2–1, dissent: board-risk",
    "tally.md",
    "reviews/decisions/<decision-id>/",
    "read as unclassified",
    "| id | severity | decision: fix now / deferred (where the design defers it) / won't fix (reason) / ask the owner | task |",
    // The 0.5.0 header, as migration 0003 writes it (spec 9).
    METRICS_HEADER_050,
    "light-lane row puts its slug in the first column",
    "`<run-id> stopped: <why>`",
    "design-v2: promoted 1a2b3c4",
    "design-v1: superseded by v2",
    "## `memory/memory.md`",
    "tentative",
    "factory-changes.md",
    "— onboarding: started",
    "current-system-v1: under review",
    "conventions-v2: promoted 1a2b3c4",
    "[base words]",
    // A piece of work's size, and a question to the owner (spec 6.1, 6.7).
    "size: small",
    "question to the owner",
    "the owner answered",
    "- next: owner:",
  ]) {
    assert.ok(text.includes(anchor), `ledger.md doesn't give ${anchor.split("\n")[0] ?? ""}`);
  }
  assert.equal(text.includes("Two more lines may come"), false, "ledger.md miscounts what comes before `- next:`");
});

/** How the coordinator tells a handled run from one that still needs it: the ledger's fixed entries. */
const LEDGER_LOOKUP = "grep -nE '<run-id> (replaced by|abandoned|stopped:)' ledger/progress.md";

/** How the coordinator closes a run it dealt with, so the briefing stops listing it. */
const CLOSES = ["factory-run --close <run-id> --replaced-by <new-run-id>", "factory-run --close <run-id> --abandoned"];

test("a handled run is ledgered by a fixed entry and closed with factory-run --close, and a listed one looked up first", () => {
  for (const rel of ["SKILL.md", "references/runs.md", "references/ledger.md"]) {
    const text = coordinatorFile(rel);
    assert.ok(text.includes(LEDGER_LOOKUP), `${rel} doesn't look a listed run up in the ledger`);
    for (const line of CLOSES) assert.ok(text.includes(line), `${rel} doesn't close a run with ${line}`);
  }
  const learning = coordinatorFile("references/learning.md");
  assert.ok(learning.includes("closed with `factory-run --close`"), "learning.md's no-run-going test doesn't close a gone run");
  const ledger = coordinatorFile("references/ledger.md");
  for (const anchor of ["— M1 T3: r0012 replaced by r0013\n", "— M1 T3: r0012 abandoned\n", LEDGER_LOOKUP]) {
    assert.ok(ledger.includes(anchor), `ledger.md doesn't give ${anchor.trim()}`);
  }
});

test("runs.md names the integrity check's control files exactly as src/run/integrity.ts has them", () => {
  const src = readFileSync(join(root, "src/run/integrity.ts"), "utf8");
  const list = /const CONTROL = \[([^\]]*)\]/.exec(src)?.[1];
  assert.ok(list !== undefined, "src/run/integrity.ts has no CONTROL list");
  const control = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "").sort();
  const line = coordinatorFile("references/runs.md")
    .split("\n")
    .find((l) => l.includes("`workspace-changed:<path>`"));
  assert.ok(line !== undefined, "runs.md has no workspace-changed line");
  const named = [...(line.split("control files:")[1] ?? "").matchAll(/`([^`]+)`/g)]
    .map((m) => (m[1] ?? "").replace(/\/$/, ""))
    .sort();
  assert.deepEqual(named, control);
});

test("runs.md checks processes fail-closed, and starts a run again with one report", () => {
  const text = coordinatorFile("references/runs.md");
  for (const anchor of [
    "if out=$(/bin/ps -E -ww -ax -o pid=,command=); then",
    "ps failed",
    "decide nothing",
    "## Starting a run again",
    "never two `report.md` files",
    "pass `--run` with a free id",
    "runs/.lock",
  ]) {
    assert.ok(text.includes(anchor), `runs.md doesn't say ${anchor}`);
  }
});

test("a hidden role's report is filed under reviews/ before a brief follows from it", () => {
  const ledger = coordinatorFile("references/ledger.md");
  for (const anchor of ["reviews/design/", "reviews/final/", "reviews/**/*.md"]) {
    assert.ok(ledger.includes(anchor), `ledger.md doesn't say ${anchor}`);
  }
  for (const rel of ["SKILL.md", "references/briefs.md"]) {
    assert.ok(coordinatorFile(rel).includes("filed under `reviews/`"), `${rel} doesn't say reports are filed first`);
  }
});

test("every mention of learning.md in the coordinator skill is a link", () => {
  const refs = [
    "runs.md",
    "briefs.md",
    "ledger.md",
    "design-phase.md",
    "milestones.md",
    "final-and-merge.md",
    "onboarding.md",
    "decisions.md",
  ];
  for (const rel of ["SKILL.md", ...refs.map((r) => `references/${r}`)]) {
    const unlinked = coordinatorFile(rel).replace(/\[[^\]\n]*\]\((?:references\/)?learning\.md\)/g, "");
    assert.equal(unlinked.includes("learning.md"), false, `${rel} names learning.md without linking it`);
  }
});

/**
 * The bodies of the fenced blocks of `text` whose opening fence is exactly ``` + `lang`, indented
 * or not (a block in a list item), with that indent taken off each line.
 */
function blocksOf(text: string, lang: string): string[] {
  return fencedBlocks(text, lang).map((b) => b.body);
}

/** `blocksOf`, each block with the 1-based line number of its first line in `text`. */
function fencedBlocks(text: string, lang: string): { body: string; first: number }[] {
  const fence = new RegExp(`^( *)\`\`\`${lang}\\n([\\s\\S]*?)^\\1\`\`\`$`, "gm");
  return [...text.matchAll(fence)].map((m) => {
    const indent = m[1] ?? "";
    const body = (m[2] ?? "")
      .split("\n")
      .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
      .join("\n");
    return { body, first: text.slice(0, m.index).split("\n").length + 1 };
  });
}

const WRITES_OR_RUNS = "asks: its arguments can write files or run programs";
const IN_INTEGRATION = "covered by acceptEdits in additionalDirectories (a trial check)";

/**
 * The commands of the coordinator skill's `sh` blocks that no allow rule covers, so Claude Code
 * asks before each (spec 8.2, R62, PF4). Each is a command the owner runs or approves, with why. A
 * `starts` entry is a command that is `starts`, or starts with it and a space, and a `command` entry
 * that command alone, placeholders filled from `SAMPLES` on both sides; a `line` entry is a whole `sh`
 * line as the skill writes it, every command in it included. A file command that stays in the
 * workspace isn't listed: `acceptEdits` lets it through with no rule (Q18), so it doesn't ask
 * (`passesInWorkspace`). A promotion's folder and copy in the integration worktree are listed, with
 * `IN_INTEGRATION`: no rule covers them, and whether the mode lets them through there is a trial check.
 */
const OWNER_ASKS: readonly (
  | { starts: string; why: string }
  | { command: string; why: string }
  | { line: string; why: string }
)[] = [
  { starts: "git push", why: "a push leaves the owner's machine: the floor" },
  { starts: "git -C <repo> push", why: "a push from the owner's main checkout: the floor" },
  { starts: "kill", why: "it ends a process: runs.md's process-gone step, each pid the owner sees" },
  // Forms with no rule (rulings S1, S3): their arguments can write files or run programs. The
  // integration worktree's carry the hooks pin too, so the owner's yes runs no tracked hook.
  { starts: "git diff", why: WRITES_OR_RUNS },
  { starts: "git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> diff", why: WRITES_OR_RUNS },
  { starts: "git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> show", why: WRITES_OR_RUNS },
  { starts: "git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> grep", why: WRITES_OR_RUNS },
  { starts: "git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> branch -d", why: WRITES_OR_RUNS },
  { starts: "git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> merge", why: "a raw merge asks: factory-merge makes every merge (call 23)" },
  { starts: "git -C <repo> diff", why: WRITES_OR_RUNS },
  { starts: "git -C <repo> branch -d", why: WRITES_OR_RUNS },
  { starts: "git -C <repo> worktree add", why: WRITES_OR_RUNS },
  { starts: "git -C <repo> log", why: WRITES_OR_RUNS },
  // Forms with no rule (ruling S6): git negates options, so a prefix naming one narrows nothing. A
  // work branch is made by factory-branch, and a landing by factory-land, which rules cover, never by
  // a raw `switch -c` or `merge --ff-only`.
  // A promotion's folder and copy in the integration worktree: no rule covers them, since a `cp` or
  // `mkdir` prefix's destination is open (rulings S4, S6), so they rest on the mode.
  { command: "cp proposals/<slug>/design-v2.md <integration>/docs/design/<slug>.md", why: IN_INTEGRATION },
  {
    command: "cp proposals/onboarding/current-system-v2.md <integration>/docs/design/current-system.md",
    why: IN_INTEGRATION,
  },
  { command: "cp proposals/onboarding/conventions-v2.md <integration>/CLAUDE.md", why: IN_INTEGRATION },
  { command: "mkdir -p <integration>/docs/design", why: IN_INTEGRATION },
  {
    line:
      "if out=$(/bin/ps -E -ww -ax -o pid=,command=); then printf '%s\\n' \"$out\" | /usr/bin/awk -v k=FACTORY_RUN " +
      `-v id="<project>.<run-id>" 'index($0 " ", " " k "=" id " ") { print $1 }'; else echo "ps failed"; fi`,
    why: "runs.md's listing of a gone runner's processes, which reads every process's environment",
  },
  {
    line: "CLAUDE_CONFIG_DIR=~/.config/software-factory/claude claude auth login --claudeai",
    why: "the workers' login, which the owner runs in a terminal of their own, never the coordinator",
  },
];

/**
 * Whether `acceptEdits` lets a command through with no rule (Q18): `mv`, `cp`, `rm`, `mkdir` or
 * `touch` whose every path is relative, with no `..`, `~`, variable or glob, so inside the workspace
 * the coordinator runs in. Task 24's move into `scenarios-dropped/` is one.
 */
function passesInWorkspace(words: readonly string[]): boolean {
  const [head, ...rest] = words;
  if (!["mv", "cp", "rm", "mkdir", "touch"].includes(head ?? "")) return false;
  const paths = rest.filter((w) => !w.startsWith("-"));
  return paths.length > 0 && paths.every((p) => !/^[/~]/.test(p) && !p.split("/").includes("..") && !/[$*?`]/.test(p));
}

test("no sh block of the coordinator skill deletes a branch: a branch delete asks the owner, so an unattended run leaves them to the owner's return", () => {
  const references = readdirSync(join(root, COORDINATOR, "references")).sort();
  const failures: string[] = [];
  for (const rel of ["SKILL.md", ...references.map((f) => `references/${f}`)]) {
    for (const block of fencedBlocks(coordinatorFile(rel), "sh")) {
      block.body.split("\n").forEach((line, k) => {
        if (/\bbranch\s+(-d|-D|--delete)\b/.test(line)) failures.push(`${rel}:${block.first + k}: ${line.trim()}`);
      });
    }
  }
  assert.deepEqual(failures, []);
  // Each place that used to delete one says the owner does, and the summaries hand them the list.
  for (const [file, says] of [
    ["milestones.md", "Don't delete the task's branches"],
    ["milestones.md", "git -C <repo> branch -d <names>"],
    ["final-and-merge.md", "don't delete it yourself"],
    ["onboarding.md", "don't delete it yourself"],
  ] as const) {
    assert.ok(coordinatorFile(`references/${file}`).includes(says), `${file} doesn't say ${says}`);
  }
});

test("the allow rules cover every command in the coordinator skill's sh blocks", () => {
  const skill = coordinatorFile("SKILL.md");
  for (const says of [
    "type `<workspace>`, `<repo>` and `<integration>` as absolute paths, single-quoted when they hold a space or another shell character",
    "Every git command names its repo with `-C`",
    "`git -C <workspace> -c core.hooksPath=<workspace>/.git/hooks …`",
    "`git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> …`",
    // The pin is one word: a spaced path quotes all of it, as `shellWord` writes the rule.
    "`-c 'core.hooksPath=/Volumes/Work/My Code/app/.git/hooks'`",
    "`'--git-dir=/Volumes/Work/My Code/app/.git/worktrees/integration'`",
    "`<integration-gitdir>` the integration worktree's own git folder, `<repo>/.git/worktrees/integration`",
  ]) {
    assert.ok(skill.includes(says), `SKILL.md doesn't say ${says}`);
  }
  assert.ok(
    coordinatorRules({ workspace: "/w", repo: "/Volumes/Work/My Code/app", integration: "/i" }).includes(
      "Bash(git -C /i '--git-dir=/Volumes/Work/My Code/app/.git/worktrees/integration' --work-tree=/i " +
        "-c 'core.hooksPath=/Volumes/Work/My Code/app/.git/hooks' add:*)",
    ),
    "SKILL.md's quoted pin isn't the rule's",
  );
  assert.equal(passesInWorkspace(["mv", "scenarios/M3.md", "scenarios-dropped/M3.md"]), true);
  const stay = [["mv", "/x", "y"], ["rm", "-rf", "~"], ["cp", "../x", "y"], ["rm", "-rf"], ["git", "mv", "a", "b"]];
  for (const words of stay) {
    assert.equal(passesInWorkspace(words), false, words.join(" "));
  }
  const rules = coordinatorRules({
    workspace: SAMPLES.workspace ?? "",
    repo: SAMPLES.repo ?? "",
    integration: SAMPLES.integration ?? "",
    hooks: SAMPLES.hooks ?? "",
  });
  const sample = (s: string): string => s.replace(/<([^<>\s]+)>/g, (m, name: string) => SAMPLES[name] ?? m);
  for (const ask of OWNER_ASKS) {
    if ("line" in ask) continue;
    const typed = sample("starts" in ask ? ask.starts : ask.command);
    assert.ok(!rules.some((r) => ruleCovers(r, typed)), `a rule covers ${typed}, which OWNER_ASKS lists`);
  }
  const asks = (typed: string): boolean =>
    OWNER_ASKS.some((a) =>
      "starts" in a
        ? typed === sample(a.starts) || typed.startsWith(`${sample(a.starts)} `)
        : "command" in a && typed === sample(a.command),
    );
  const references = readdirSync(join(root, COORDINATOR, "references")).sort();
  const files = ["SKILL.md", ...references.map((f) => `references/${f}`)];
  const failures: string[] = [];
  const linesSeen = new Set<string>();
  let checked = 0;
  for (const rel of files) {
    for (const block of fencedBlocks(coordinatorFile(rel), "sh")) {
      const lines = block.body.split("\n");
      for (let k = 0; k < lines.length; k++) {
        const n = block.first + k;
        let line = lines[k] ?? "";
        // A trailing backslash continues the command on the next line.
        while (line.endsWith("\\") && k + 1 < lines.length) line = `${line.slice(0, -1)} ${lines[++k] ?? ""}`;
        const asked = OWNER_ASKS.find((a) => "line" in a && a.line === line.trim());
        if (asked !== undefined && "line" in asked) {
          linesSeen.add(asked.line);
          checked++;
          continue;
        }
        for (const { words, text } of shellCommands(line)) {
          checked++;
          const typed = sample(text.trim());
          if (rules.some((r) => ruleCovers(r, typed))) continue;
          if (asks(typed)) continue;
          if (passesInWorkspace(words.map(sample))) continue;
          failures.push(`${COORDINATOR}/${rel}:${n}: ${typed}`);
        }
      }
    }
  }
  assert.deepEqual(failures, [], "commands no allow rule covers and OWNER_ASKS doesn't list");
  assert.ok(checked > 100, `only ${checked} commands checked`);
  for (const ask of OWNER_ASKS) {
    if ("line" in ask) assert.ok(linesSeen.has(ask.line), `no sh block holds OWNER_ASKS's line ${ask.line}`);
  }
});

/** The first parts of the settings keys (defaults/factory.md's key list), as a `key: value` span starts. */
const SETTING_SPAN =
  /^(?:project|repo|stage|shape|push\.remote|main-branch|autonomy|auto-resume|scope|size|(?:gates|roles|parallel|fix-rounds|scenarios|security|sandbox|guard|promote|stages|budget)\.[a-z0-9.-]+): /;

/** A settings span that turns a check off: a standing compromise wherever it stands (spec 6.2). */
const TURNS_CHECK_OFF = /^(?:security\.review-designs: false|scenarios\.depth: none)$/;

/**
 * A temp workspace (and HOME, and repo folder) holding learning.md's sample role files in `roles/`,
 * with `lines` as its factory.md, over `project: sample-app` and `repo: <repo>` unless `lines` sets
 * them. Returns what `factory-config check` reports for it, and the parts a run's preflight takes.
 */
function sampleWorkspace(
  t: TestContext,
  lines: string[],
  roleFiles: string[],
): { problems: string[]; workspace: string; repo: string; c: Effective } {
  const home = tempDir(t);
  const workspace = tempDir(t);
  const repo = tempDir(t);
  mkdirSync(join(workspace, "roles"));
  for (const file of roleFiles) {
    const name = parseRoleFile(file, "sample").name;
    writeFileSync(join(workspace, "roles", `${name}.md`), file);
  }
  const keys = new Map<string, string>([
    ["project", "sample-app"],
    ["repo", repo],
  ]);
  for (const line of lines) {
    const sep = line.indexOf(": ");
    if (line.trim() === "" || line.startsWith("#") || sep < 0) continue;
    keys.set(line.slice(0, sep), line.slice(sep + 2));
  }
  const block = [...keys].map(([k, v]) => `${k}: ${v}`).join("\n");
  writeFileSync(join(workspace, "factory.md"), `# Sample\n\n\`\`\`factory\n${block}\n\`\`\`\n`);
  const l = layout({ HOME: home });
  const c = loadConfig(workspace, l);
  const problems = validate(c, knownRoles(c.workspace, l), builderRoles(c.workspace, l.pluginRoot), ENGINES);
  return { problems, workspace: c.workspace, repo, c };
}

test("learning.md's settings lines and sample role files pass factory-config check and the runner's checks", (t) => {
  const text = coordinatorFile("references/learning.md");
  const roleFiles = blocksOf(text, "markdown").filter((b) => b.startsWith("---\n"));
  assert.ok(roleFiles.length > 0, "learning.md has no sample role file");

  const blocks = blocksOf(text, "factory");
  assert.ok(blocks.length > 0, "learning.md has no factory block");
  for (const block of blocks) {
    const { problems } = sampleWorkspace(t, block.split("\n"), roleFiles);
    assert.deepEqual(problems, [], `a factory block of learning.md fails the check:\n${block}`);
  }

  const spans = [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? "").filter((s) => SETTING_SPAN.test(s));
  assert.ok(spans.length > 0, "learning.md has no settings line in backticks");
  for (const span of spans) {
    if (span.includes("<")) continue;
    const { problems } = sampleWorkspace(t, [span], roleFiles);
    // A span that turns a check off is the one standing compromise, for its own key (spec 6.2).
    const key = span.slice(0, span.indexOf(": "));
    const expected = TURNS_CHECK_OFF.test(span)
      ? [`standing-compromise: ${key} = ${span.slice(key.length + 2)}  (project)`]
      : [];
    const got = problems.map((p) => p.replace(/\): .*$/, ")"));
    assert.deepEqual(got, expected, `learning.md's \`${span}\` fails the check`);
  }

  // The open samples are checked under the first block's settings, its guard.extra-phrases included.
  const { workspace, repo, c } = sampleWorkspace(t, (blocks[0] ?? "").split("\n"), roleFiles);
  const set = loadPatterns(workspace, c);
  const commonPath = join(root, "roles/_common.md");
  const common = readFileSync(commonPath, "utf8");
  let open = 0;
  for (const file of roleFiles) {
    const role = resolveRole(parseRoleFile(file, "sample").name, workspace, root);
    if (role.clearance !== "open") continue;
    open++;
    const prompt = { text: composePrompt(common, role), sources: promptSources(commonPath, common, role) };
    const o = { role, prompt, briefText: "", inputs: [], workspace, repo, pluginRoot: root, set };
    assert.deepEqual(preflight(o), [], `${role.name}'s sample is refused`);
  }
  assert.ok(open > 0, "learning.md has no open sample role, whose prompt the runner would check");
});

const readRepo = (rel: string): string => readFileSync(join(root, rel), "utf8");

test("the verifier and the final reviewer quote the product in code, never in prose, as the other reviewers do", () => {
  for (const role of ["verifier", "final-reviewer", "architecture-reviewer", "security-reviewer", "design-reviewer"]) {
    const text = readRepo(`roles/${role}.md`);
    assert.match(text, /fenced blocks/, `${role}.md doesn't quote in fenced blocks`);
  }
  assert.match(readRepo("roles/verifier.md"), /product's output and text in fenced blocks or code spans, never in your prose/);
  assert.match(readRepo("roles/final-reviewer.md"), /product's output and text in fenced blocks or code spans, never in your prose/);
});

test("guard-hits.md tells a quoted report or role text from a leak before rebuilding, and never rebuilds a quote away", () => {
  const text = coordinatorFile("references/guard-hits.md");
  const bullet = text.split("\n").find((l) => l.includes("**`report-text` or `role-text`:**"));
  assert.ok(bullet !== undefined, "guard-hits.md has no report-text/role-text bullet at a task's merge");
  for (const anchor of ["quote-or-leak test", "runs/<review-run-id>/run.json", "never rebuilt away", "`guard.allow`"]) {
    assert.ok(text.includes(anchor), `guard-hits.md doesn't say ${anchor}`);
  }
});

/** The one way a `guard.allow` entry is made (trial fixes §1; final review, Important 1). */
const GUARD_ALLOW_STEP = "propose the entry and its ruling to the owner, and edit `factory.md` at their yes, with no run going";

test("every guard.allow entry is the owner's: proposed with its ruling, and made at their yes", () => {
  for (const [rel, times] of [
    ["references/guard-hits.md", 2],
    ["references/runs.md", 1],
  ] as const) {
    const count = coordinatorFile(rel).split(GUARD_ALLOW_STEP).length - 1;
    assert.ok(count >= times, `${rel} gives the guard.allow step ${count} time(s), not ${times}`);
  }
  const learning = coordinatorFile("references/learning.md");
  const always = learning.slice(learning.indexOf("**Always the owner"), learning.indexOf("**Small changes follow"));
  assert.match(always, /^- \*\*Any `guard\.allow` entry/m, "learning.md's Always the owner list has no guard.allow entry");
  for (const rel of ["SKILL.md", ...markdownFiles(`${COORDINATOR}/references`).map((f) => `references/${basename(f)}`)]) {
    const text = coordinatorFile(rel);
    for (const line of text.split("\n").filter((l) => l.includes("guard.allow"))) {
      assert.doesNotMatch(line, /`guard\.allow`[^.]*\b(?:as|is) a ruling\b/, `${rel} still adds to guard.allow as a ruling alone`);
    }
  }
});

/** The section of `text` from the heading `start` to the next heading of its level, or the end. */
function sectionOf(text: string, start: string): string {
  const at = text.indexOf(start);
  assert.ok(at >= 0, `no ${start}`);
  const level = /^#+/.exec(start)?.[0] ?? "#";
  const rest = text.slice(at + start.length);
  const next = rest.search(new RegExp(`^${level} `, "m"));
  return next < 0 ? rest : rest.slice(0, next);
}

test("the final review's prose fixes: base words at the start and at each merge, scopes, re-reviews, workspaces, runbook and specs", () => {
  // Spec 12.1: `--base-words` runs at onboarding, or at the first design with no onboarding, and
  // after each fast-forward of a piece of work; never at a promotion, a summary or onboarding's landing.
  const baseWords = (rel: string): string[] =>
    coordinatorFile(rel)
      .split("\n")
      .flatMap((l) => [...l.matchAll(/factory-guard --base-words [^\s`]+/g)].map((m) => m[0]));
  assert.deepEqual(baseWords("references/design-phase.md"), ["factory-guard --base-words <main-branch>"]);
  assert.deepEqual(baseWords("references/milestones.md"), [], "milestones.md still lists base words");
  assert.deepEqual(baseWords("references/onboarding.md"), ["factory-guard --base-words <base>"]);
  assert.ok(
    sectionOf(coordinatorFile("references/final-and-merge.md"), "### The steps (R27)").includes(
      "factory-guard --base-words <main-branch>",
    ),
    "final-and-merge.md doesn't list the base words a merge brought",
  );
  const milestones = coordinatorFile("references/milestones.md");
  assert.equal(milestones.includes("so its findings may go as written"), false, "milestones.md sends every word as written");
  assert.ok(
    coordinatorFile("references/onboarding.md").includes("(`docs/design/current-system.md` by default"),
    "onboarding.md doesn't say docs/design is promote.design-dir's default",
  );
  const design = coordinatorFile("references/design-phase.md").split("\n");
  const reviewerBrief = design.find((l) => l.startsWith("   - **The design reviewer:**"));
  assert.ok(reviewerBrief?.includes("With a `scope` set, the scope too"), "design-phase.md's design reviewer brief has no scope");
  const reReview = design.find((l) => l.startsWith("   - **The design reviewer** re-reviews"));
  assert.ok(reReview?.includes("when it has Blocker or Major fixes to verify"), "design-phase.md re-reviews a Minor-only revision");

  const setup = readRepo("skills/factory-setup/SKILL.md");
  assert.ok(setup.includes("to every `factory-init <project>` command in step 2"), "the setup skill's --workspace misses some runs");
  assert.equal(setup.includes("the path of the first `git-init` line"), false, "the setup skill names the workspace by the first git-init line");
  assert.ok(setup.includes("whose kind is `git-init` exactly"), "the setup skill doesn't say which git-init line is the workspace's");

  const onboardingRunbook = readRepo("trial/onboarding/runbook.md");
  assert.equal(onboardingRunbook.includes('"$base..main"'), false, "the onboarding runbook still uses an unchecked $base");
  assert.equal(onboardingRunbook.split('"${base:?}..main"').length - 1, 2, "the onboarding runbook's base checks don't stop on an unset base");

  const fixes = sectionOf(readRepo("docs/design/2026-11-25-trial-fixes.md"), "## 1. The guard");
  assert.ok(fixes.includes("the open inputs its run was given"), "trial fixes §1 isn't amended for R47");
  const master = readRepo("docs/design/design.md");
  assert.equal(master.includes("its own run's inputs"), false, "design.md still says its own run's inputs");
  assert.ok(master.includes("found in its own run's open inputs"), "design.md doesn't say open inputs");
});

test("every later verifier run of a milestone takes its earlier verifier reports, and numbers new ids after the highest", () => {
  const verifier = readRepo("roles/verifier.md");
  assert.match(verifier, /each new id takes the next `<n>` after the highest `VER-<m>-<n>` in any report you are given/);
  for (const rel of ["references/briefs.md", "references/milestones.md"]) {
    const text = coordinatorFile(rel);
    assert.ok(/every later verifier run of (a|the) milestone/i.test(text), `${rel} doesn't give later verifier runs the earlier reports`);
    assert.ok(text.includes("after the highest"), `${rel} doesn't say how new ids are numbered`);
  }
});

test("the defaults say what each parallel cap counts, and learning.md reads only the models and efforts the owner pinned", () => {
  const defaults = readRepo("defaults/factory.md");
  assert.match(defaults, /`parallel\.builders`: how many runs of roles of kind `builder`/);
  assert.match(defaults, /`parallel\.checks`: how many runs of every other role/);
  assert.ok(coordinatorFile("references/learning.md").includes("any models and efforts they pinned"));
});

test("the trial's runbook looks for the sandbox setting in every settings file the session reads", () => {
  const runbook = readRepo("trial/runbook.md");
  for (const where of [
    "~/.claude/settings.json",
    ".claude/settings.local.json",
    "~/factories/sf-trial/.claude/settings.json",
    "managed-settings.json",
  ]) {
    assert.ok(runbook.includes(where), `the runbook doesn't look in ${where}`);
  }
});

test("the README, the changelog and the design say what this follow-up added", () => {
  const readme = readRepo("README.md");
  for (const anchor of ["--git-preview", "`scope`", "onboard"]) {
    assert.ok(readme.includes(anchor), `the README doesn't say ${anchor}`);
  }
  assert.ok(readRepo("CHANGELOG.md").includes("## 0.2.0 (2026-11-27)"), "the changelog has no 0.2.0 section");
  assert.ok(
    readRepo("docs/design/design.md").includes("2026-11-24-onboarding-and-auto-resume.md"),
    "design.md doesn't point to the onboarding and auto-resume design",
  );
  assert.ok(
    readRepo("trial/runbook.md").includes("not at the range's base"),
    "the runbook's step 8 doesn't say a hit can only be words not at the range's base",
  );
});

test("the trial's runbook, the README, the changelog and the design say what the trial fixes added", () => {
  const runbook = readRepo("trial/runbook.md");
  assert.ok(runbook.includes("size: small"), "the runbook doesn't hold size: small");
  assert.ok(readRepo("README.md").includes("budget.design-lines"), "the README doesn't name budget.design-lines");
  assert.ok(readRepo("CHANGELOG.md").includes("budget"), "the changelog doesn't name the budgets");
  assert.ok(
    readRepo("docs/design/design.md").includes("2026-11-25-trial-fixes.md"),
    "design.md doesn't point to the trial fixes",
  );
});

test("the trial runs the whole lifecycle on the installed release, then a small change through the light lane", () => {
  const runbook = readRepo("trial/runbook.md");
  for (const anchor of ['"$SF"/bin/', "diff -r -x .git -x node_modules", "claude plugin list --json", "small-change.md"]) {
    assert.ok(runbook.includes(anchor), `the runbook doesn't hold ${anchor}`);
  }
  for (const gone of ["## The re-trial", "~/repos/software-factory/bin/"]) {
    assert.equal(runbook.includes(gone), false, `the runbook still holds ${gone}`);
  }
  assert.ok(readRepo("trial/onboarding/runbook.md").includes("scratch file"), "the onboarding runbook has no scratch file check");
});

/** Each use of the word `security` in `text`, as the text from the start of its word (back to the whitespace or `;|&(` before it) to the end. */
function usesIn(text: string): string[] {
  return [...text.matchAll(/\bsecurity\b/g)].map((m) => {
    const before = text.slice(0, m.index);
    const start = Math.max(...[" ", "\t", ";", "|", "&", "("].map((c) => before.lastIndexOf(c))) + 1;
    return text.slice(start);
  });
}

/**
 * Every use of the word `security` inside a fenced block of `md` (``` or ~~~, one left open running
 * to the end) or a 4-space indented code block (after a blank line), each to the end of its line once
 * lines ending in a backslash are joined to the next; and outside them, in each paragraph (its lines
 * joined, so a span may break across a line), inside an inline code span or a `<code>` element, each
 * to the end of its span.
 */
function securityUses(md: string): string[] {
  const uses: string[] = [];
  const code = (block: string): void => {
    for (const joined of block.replace(/\\\n\s*/g, " ").split("\n")) uses.push(...usesIn(joined));
  };
  const prose = (paragraph: string): void => {
    for (const span of paragraph.matchAll(/(`+)([\s\S]+?)\1|<code>([\s\S]*?)<\/code>/g)) uses.push(...usesIn((span[2] ?? span[3] ?? "").replace(/\s+/g, " ")));
  };
  let fence = "";
  let block = "";
  let paragraph = "";
  let indented = "";
  let blank = true;
  for (const line of md.split("\n")) {
    const marker = /^\s*(```|~~~)/.exec(line)?.[1];
    if (marker !== undefined && (fence === "" || marker === fence)) {
      if (fence !== "") {
        code(block);
        block = "";
      } else {
        code(indented);
        indented = "";
        prose(paragraph);
        paragraph = "";
      }
      fence = fence === "" ? marker : "";
      blank = true;
      continue;
    }
    if (fence !== "") {
      block += `${line}\n`;
      continue;
    }
    if (/^( {4}|\t)/.test(line) && (blank || indented !== "")) {
      indented += `${line}\n`;
      continue;
    }
    if (indented !== "" && line.trim() === "") {
      indented += "\n";
      continue;
    }
    code(indented);
    indented = "";
    if (line.trim() === "") {
      prose(paragraph);
      paragraph = "";
      blank = true;
    } else {
      paragraph += `${line}\n`;
      blank = false;
    }
  }
  code(block);
  code(indented);
  prose(paragraph);
  return uses;
}

test("securityUses allows only the count's dump-keychain", () => {
  const fence = (body: string, marker = "```"): string => `text\n\n${marker}sh\n${body}\n${marker}\n`;
  assert.deepEqual(securityUses(fence("/usr/bin/security dump-keychain | /usr/bin/grep -c x")), ["/usr/bin/security dump-keychain | /usr/bin/grep -c x"]);
  assert.deepEqual(securityUses("Prose about security, and `copilot` in a span.\n"), []);
  assert.deepEqual(securityUses("Run `security export -k login.keychain` now.\n"), ["security export -k login.keychain"]);
  for (const mutant of [
    fence("/usr/bin/security find-internet-password -ws github.com"),
    fence("/usr/bin/security dump-keychain \\\n  -d | /usr/bin/grep -c x"),
    fence("security export -k login.keychain"),
    fence("/usr/bin/security dump-keychain -d | /usr/bin/grep -c x"),
    fence("x=$(security dump-keychain | /usr/bin/grep -c x)"),
    fence("/usr/bin/security dump-keychain -d", "~~~"),
    "Run `/usr/bin/security dump-keychain -d` now.\n",
    "`/usr/bin/security find-internet-password -w -s github.com`\n",
    "Run `/usr/bin/security\ndump-keychain -d` now.\n",
    "text\n\n    /usr/bin/security dump-keychain -d\n",
    "Run <code>/usr/bin/security export -k login.keychain</code> now.\n",
    "text\n\n```sh\n/usr/bin/security dump-keychain -d\n",
    "text\n\n    /usr/bin/security dump-keychain -d\n```sh\necho never closed\n",
  ]) {
    const uses = securityUses(mutant);
    assert.ok(uses.length > 0 && uses.some((u) => !u.startsWith("/usr/bin/security dump-keychain |")), `allowed: ${mutant}`);
  }
});

test("every probe in verified-cli.md's Copilot table has its section and is the script's, by hand, or read from the script's", () => {
  const doc = readRepo("docs/verified-cli.md");
  const table = doc.slice(doc.indexOf("| Probe | What | Prompts | Exit |"));
  const rows = [...table.slice(0, table.indexOf("\n\n")).matchAll(/^\| (C\d+) \| ([^|]*) \|/gm)].map((m) => [m[1] ?? "", m[2] ?? ""] as const);
  assert.ok(rows.length >= 17, `the table has ${rows.length} rows`);
  assert.ok(rows.some(([c]) => c === "C17"), "the table has no C17 row");
  // C17's row says what it runs (the stripped copy, the three runs, up to 3 prompts) and its one PASS, with its conditions.
  assert.ok(
    table.includes(
      "\n| C17 | (0) no copy, unsandboxed (the negative control); (1) a copy stripped to the login keys, unsandboxed; (2) the same under the probe profile | up to 3 | PASS 2026-12-01, one run (the owner's Mac, 1.0.117, the owner's own `copilot login`) |\n",
    ),
    "verified-cli.md's Copilot table has a stale C17 row",
  );
  // C17's section says the probe tolerates the real config's whole-line `//` comments, and what a moot with items left means.
  const c17Section = doc.slice(doc.indexOf("\n## C17. "));
  for (const sentence of [
    "The real `~/.copilot/config.json` starts with whole-line `//` comment lines; the probe drops those lines (only lines whose first non-space characters are `//`) before it reads the rest as JSON, and accepts nothing else that is not JSON.",
    "A config that names no login while `copilot-cli` items remain says how many remain and that the interim rule is NOT met: remove them in Keychain Access (or sign in with `copilot login` and run C17 again).",
  ]) {
    assert.ok(c17Section.includes(sentence), `verified-cli.md's C17 section lacks: ${sentence}`);
  }
  const manual = PROBES_MANUAL.join("\n");
  for (const [c, what] of rows) {
    assert.ok(doc.includes(`\n## ${c}. `), `verified-cli.md has no ${c} section`);
    const readFrom = /^read from ((?:C\d+(?:, | and )?)+)/.exec(what)?.[1];
    if (PROBES.has(c.toLowerCase())) continue;
    if (what.startsWith("by hand")) assert.match(manual, new RegExp(`(^|\\n)${c}:`), `${c} is by hand but not in the script's MANUAL`);
    else if (readFrom !== undefined) {
      for (const named of readFrom.match(/C\d+/g) ?? []) assert.ok(PROBES.has(named.toLowerCase()), `${c} reads from ${named}, which the script lacks`);
    } else assert.fail(`${c} is in verified-cli.md's table but neither the script's, by hand, nor read from the script's`);
  }
});

test("the runbook's Copilot leg", () => {
  const runbook = readRepo("trial/runbook.md");
  const start = "#### Then a change on Copilot";
  const at = runbook.indexOf(start);
  assert.ok(at >= 0, `the runbook has no ${start}`);
  assert.ok(at > runbook.indexOf("#### Then a small change, through the light lane"), "the Copilot leg doesn't come after the light lane's change");
  const rest = runbook.slice(at + start.length);
  const leg = rest.slice(0, rest.search(/^#{1,4} /m));
  for (const anchor of [
    "](small-change-copilot.md)",
    "check copilot-login: ok",
    "roles.builder.engine: copilot",
    "roles.task-reviewer.engine: copilot",
    "factory-metrics --work <slug>",
    "otherModels",
    "~/.copilot",
    "copilot-leg",
    // The model lines are the profile template's and the README's.
    "engines.copilot.models.sonnet: claude-sonnet-5.5",
    "engines.copilot.models.opus: claude-opus-5.5",
    "the account that has the paid Copilot plan",
    // The Keychain: every copilot-cli item counted, C17's one PASS with its limits, the Claude-worker rule kept (T21; C17's result).
    "dump-keychain",
    "stand-in Keychain file",
    "C17",
    "[C17](../docs/verified-cli.md#c17-the-keychain-denials-positive-control) passed on 2026-12-01, once, on the owner's Mac and Copilot CLI 1.0.117: one run, on that Mac and that Copilot version, and this leg does not stand in for it.",
    "Re-run C17 after a Copilot CLI upgrade (if `copilot --version` no longer prints 1.0.117), as its section says",
    "since C17 shows nothing about Claude workers",
    "it needs a `copilot login` of your own, and no workers' token",
    "keep no `copilot login` of your own on this Mac before setting any role to Copilot",
    // C15's read-only staging and the login's cwd, which only the real Copilot can confirm (T14, T15).
    "COPILOT_READ_ONLY_STAGING",
    "with its working folder in the run's Copilot home",
    // C11 again, and C12.
    "lsof",
    "session list",
    // The count catches only a new item, so it must start at 0 (T22 fix 1).
    "If it isn't `0`, stop: set no role to Copilot until it is, since the rule above (no `copilot login` of your own) isn't met.",
    "The count shows a new item, not a changed one, which is why it must start at `0`.",
    "keep no `copilot login` of your own until both roles are back on `claude` or the workspace is removed",
    "factory-run --stop",
    // The leg runs only after C17's PASS, still the owner's choice; re-run after an upgrade; moot means sign in and run C17 again.
    "C17 passed on 2026-12-01, on Copilot CLI 1.0.117; re-run it after a Copilot upgrade, and then run this leg only if C17's verdict was PASS",
    "made only with the rule above met: no `copilot login` of your own, and a count of `0`",
    "with the C17 verdict you rely on (its date and Copilot version) and the counts",
    "if it read moot (no `copilot-cli` item to test), sign in with `copilot login`, run C17 again, and sign out again before the leg",
    "If C17 failed, stop: set no role to Copilot",
    "If you decline, skip the leg: `check-trial` then reports only `unmet copilot-leg`",
    "is not evidence that the deny holds against a lookup",
    // --check-login prints no version; a missing copilot-login line means no copilot on the PATH.
    "missing `check copilot-login:` line means no `copilot` on the workers' `PATH`",
    // Where the notes and the figures come from, and what copilot-leg proves.
    "in `factory-run`'s output, as the coordinator's session saw it",
    "as the worker left it",
    "premium-request usage on GitHub",
    "suite run is a builder run too, but `copilot-leg` asks only for one builder run and one task-reviewer run",
    // C15, the login, the stamp, C11's sampling.
    "whether the run failed or not",
    "A run that ends `done` confirms it: its login ran and its worker started.",
    "never change the login's folder or profile on the spot",
    '[ -f "$TMPDIR/sf-copilot-leg" ] || echo "no stamp: this check did not run"',
    "~/.agents",
    '/usr/sbin/lsof -a -P -i -u "$USER"',
    "not sampled",
    "--start",
    "/usr/bin/security dump-keychain",
    // The log's window starts from the owner's own clock, before the change (T22 fix 2).
    "/bin/date '+%Y-%m-%d %H:%M:%S'",
    "/usr/bin/log show --start '<the time you kept>'",
    "The time you give must be before the run's start; a later one shows nothing and checks nothing.",
    // A Keychain dialog is denied, and counts as a rise.
    "During the leg, deny any Keychain dialog (never Always Allow), and treat it as a rise in the count: stop any Copilot run in progress, revoke the token, and note it as a C17 finding.",
    // Telling the run's processes from the coordinator's.
    "the coordinator's own `node` and `claude` among them",
    "/bin/ps -E -ww -ax -o pid=,pgid=,command= | /usr/bin/awk -v id='sf-trial.<run-id>' 'index($0 \" \", \" FACTORY_RUN=\" id \" \") { print \"pid \" $1 \", group \" $2 }'",
    "/usr/sbin/lsof -a -P -i -g <group>",
    // The stamp check covers every folder ownerPrivate denies.
    'find ~/.copilot ~/Library/Caches/copilot ~/.config/github-copilot ~/.agents -newer "$TMPDIR/sf-copilot-leg" 2>/dev/null',
  ]) {
    assert.ok(leg.includes(anchor), `the runbook's Copilot leg doesn't hold ${anchor}`);
  }
  for (const claim of ["C17 holds on every", "C17 has passed", "C17 probe passed", "the Keychain denial is verified", "the Keychain denial is proven"]) {
    assert.equal(leg.includes(claim), false, `the Copilot leg says ${claim}`);
  }
  for (const stale of [
    "as well as a changed one",
    "`check copilot:` with Copilot's version",
    "its `stderr.log` a note",
    "that Copilot still runs so is not verified",
    "anything but `failed`",
    "--last 30m",
    "lsof -a -P -i -c copilot",
    "give it as your local time",
    "<startedAt, local time>",
    "still to be written",
    "Running this leg before C17 exists and passes",
    "has not yet been run on a real account",
    "Run C17 first",
    "the interim rule",
  ]) {
    assert.equal(leg.includes(stale), false, `the Copilot leg still holds ${stale}`);
  }
  assert.ok(
    runbook.includes("Copilot CLI is installed before setup"),
    "the runbook doesn't make Copilot CLI a prerequisite",
  );
  // Step 9 always revokes the trial's token.
  assert.equal(runbook.includes("unless you keep it for real projects"), false, "step 9 lets the trial's token live on");
  assert.ok(runbook.includes("Make a fresh one for real projects"), "step 9 doesn't make a fresh token for real projects");
  assert.ok(runbook.includes("always revoke the trial's token"), "step 9 doesn't always revoke the trial's token");
  assert.ok(runbook.includes("If you declined the leg and made no token, skip this."), "step 9 asks an owner with no token to revoke one");
  // Setup's summary shows Copilot's version, which the leg's prerequisite notes.
  assert.ok(readRepo("skills/factory-setup/SKILL.md").includes("`check claude:` and `check copilot:`"), "the setup skill's summary leaves out check copilot:");
  // The Keychain commands go by path and never print an item's data: in a fenced block (with backslash-continued lines
  // joined) or an inline code span, every use of `security` is exactly the count's `/usr/bin/security dump-keychain |` (an allow-list).
  const trialDocs = readdirSync(join(root, "trial"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => [f, readRepo(`trial/${f}`)] as const);
  assert.ok(trialDocs.length > 1, "no trial docs read");
  for (const [f, text] of trialDocs) {
    assert.equal(text.includes("find-generic-password"), false, `trial/${f} uses find-generic-password`);
    for (const use of securityUses(text)) {
      assert.ok(use.startsWith("/usr/bin/security dump-keychain |"), `trial/${f} runs security other than the count: ${use}`);
    }
    assert.doesNotMatch(text, /(^|[\s(`])security dump-keychain/m, `trial/${f} runs security by its bare name`);
    assert.doesNotMatch(text, /(^|[\s(`])lsof /m, `trial/${f} runs lsof by its bare name`);
  }
  // The leg's names are the code's: the constant and the template's model lines.
  assert.ok(readRepo("src/engines/copilot.ts").includes("export const COPILOT_READ_ONLY_STAGING"), "copilot.ts lost COPILOT_READ_ONLY_STAGING");
  const template = readRepo("templates/profile.md");
  for (const line of ["engines.copilot.models.sonnet: claude-sonnet-5.5", "engines.copilot.models.opus: claude-opus-5.5"]) {
    assert.ok(template.includes(`# ${line}\n`), `templates/profile.md has no # ${line}`);
  }
  assert.ok(readRepo("trial/small-change-copilot.md").includes("keep it small"), "small-change-copilot.md doesn't ask to keep it small");
  assert.ok(runbook.includes("trial: all 11 checks met"), "the runbook's step 8 doesn't expect 11 checks");
  assert.ok(runbook.includes("~/repos/software-factory-0.3.0"), "the runbook doesn't install 0.3.0");
  for (const stale of ["all 10 checks met", "software-factory-0.2.0", "software-factory--v0.2.0"]) {
    assert.equal(runbook.includes(stale), false, `the runbook still holds ${stale}`);
  }
});

test("CONTRIBUTING gives the release steps and the guard's rule", () => {
  const contributing = readRepo("CONTRIBUTING.md");
  for (const anchor of [
    "npm version <v> --no-git-tag-version",
    "claude plugin tag .",
    "src/upgrade/migrations/",
    "**Upgrade**",
    "no new guard pattern or hidden phrase without a trial finding",
    "a migration step for the workspace copies",
  ]) {
    assert.ok(contributing.includes(anchor), `CONTRIBUTING.md doesn't hold ${anchor}`);
  }
});

test("the README, the changelog and the design say what 0.2.0 adds", () => {
  const readme = readRepo("README.md");
  for (const anchor of [
    "## Stopping, pausing and removing",
    "engines.claude.fable: none",
    "Opus at `xhigh`",
    "acceptEdits",
    "factory-upgrade --dry-run",
    "git revert",
    "timeout.minutes",
    "sandbox.writable",
    "shared by every run",
    "git -C <repo> worktree prune",
    "factory-run --stop <run-id>",
    "factory-run --leftovers",
    "all-decisions",
    "major-decisions",
    "board.size",
    "intake.default-size",
    // The read-back greps are decisions.md's, a finding's id after the decision's included.
    "grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?major ' ledger/rulings.md",
    "grep -E ' D[0-9]{4} ([A-Z]+-[^ ]+ )?[a-z]+ board: ' ledger/rulings.md",
  ]) {
    assert.ok(readme.includes(anchor), `the README doesn't hold ${anchor}`);
  }
  for (const gone of ["`guided`, `balanced` or `autonomous`", "or after `/reload-plugins` in a running one"]) {
    assert.equal(readme.includes(gone), false, `the README still holds ${gone}`);
  }
  for (const grep of readme.split("\n").filter((line) => line.startsWith("grep -E ' D[0-9]{4} "))) {
    assert.ok(coordinatorFile("references/decisions.md").includes(grep), `decisions.md doesn't read back with ${grep}`);
  }

  const release = sectionOf(readRepo("CHANGELOG.md"), "## 0.2.0 (2026-11-27)");
  assert.ok(release.trimStart().startsWith("- **Upgrade**"), "the changelog's 0.2.0 section doesn't start with its Upgrade line");
  for (const anchor of [
    "fix-rounds.cap",
    "factory-upgrade",
    "factory-branch",
    "factory-land",
    "factory-push",
    "factory-deploy",
    "repo-mismatch",
    "workspace-unregistered",
  ]) {
    assert.ok(release.includes(anchor), `the changelog's 0.2.0 section doesn't hold ${anchor}`);
  }

  assert.ok(
    sectionOf(readRepo("docs/design/design.md"), "## 15.").includes("2026-11-26-review-fixes-and-versioning.md"),
    "design.md's section 15 doesn't point to the review fixes and versioning design",
  );

  const spec = readRepo("docs/design/2026-11-26-review-fixes-and-versioning.md");
  const amended = sectionOf(spec, "## 18. Amended during the build");
  for (let n = 1; n <= 17; n++) assert.ok(amended.includes(`**S${n}.**`), `the spec's amendment doesn't list S${n}`);
  for (const tool of ["factory-branch", "factory-land", "factory-push", "factory-deploy"]) {
    assert.ok(amended.includes(tool), `the spec's amendment doesn't name ${tool}`);
  }
  for (const section of ["### 6.6", "### 8.2", "## 10.", "### 13.6"]) {
    assert.ok(sectionOf(spec, section).includes("(section 18)"), `the spec's ${section} doesn't point to its amendment`);
  }

  // The review's corrections: claims that said more than the code or the probes do.
  for (const anchor of [
    "0.1.0 was never tagged",
    "`f4ac558`",
    "most likely ends in that version",
    "grep -E -- '-factory-worktrees-<project>-r[0-9]{4,}$'",
    "`factory-land` doesn't",
    "shrink the list of what workers can't read",
    "settles each open finding with the breaker rules, as decisions by class",
  ]) {
    assert.ok(readme.includes(anchor), `the README doesn't hold ${anchor}`);
  }
  assert.ok(release.includes("or prefixes whose further arguments can't write outside their repo"), "the changelog overstates the allow rules");
  assert.ok(amended.includes("`factory-land` reads no gate"), "the spec's known limits don't say factory-land reads no gate");
  assert.ok(amended.includes("reverable if needed"), "the spec's 18.2 doesn't quote the owner verbatim");
  assert.ok(amended.includes("unverified, and a trial check"), "the spec's S4 doesn't say it is unverified");
  assert.ok(sectionOf(spec, "### 13.5").includes("([A-Z]+-[^ ]+ )?major"), "the spec's 13.5 shows the old grep");
  assert.ok(
    readRepo("defaults/factory.md").includes("settles each open finding with the breaker rules"),
    "defaults/factory.md's fix-rounds.cap doesn't say what happens at the cap",
  );

  assert.equal(
    coordinatorFile("references/decisions.md").includes("a ruling at a cap"),
    false,
    "decisions.md still says a ruling at a cap",
  );
  const cli = readRepo("docs/verified-cli.md");
  assert.equal(cli.includes("every Task 16 form matched"), false, "verified-cli.md still says every Task 16 form matched");
  assert.ok(
    sectionOf(cli, "## Consequences, by task").includes("and for a folder install's changed manifest"),
    "verified-cli.md's Task 31 consequence doesn't name a folder install's changed manifest",
  );
});

/** The interim rule's sign-out: the CLI's own logout, with `copilot logout` only where a version has it, then the Keychain check. */
const SIGN_OUT =
  "sign out with the CLI's own logout (`/logout` in a `copilot` session, or `copilot logout` if your version has it), then check that Keychain Access holds no `copilot-cli` item and delete any that is left";

test("no doc names `copilot logout` as the only way to sign out", () => {
  const files = ["README.md", "CHANGELOG.md", "CONTRIBUTING.md"];
  const walk = (dir: string): void => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith(".md")) files.push(rel);
    }
  };
  walk("skills");
  walk("docs");
  for (const rel of files) {
    const text = readRepo(rel);
    assert.equal(/copilot logout`(?! if your version has it)/.test(text), false, `${rel} names \`copilot logout\` as the only way to sign out`);
  }
});

test("the README, the changelog, CONTRIBUTING and the design say what 0.3.0 adds", () => {
  // A heading's section, up to the next heading of its level or higher.
  const under = (text: string, start: string): string => {
    const at = text.indexOf(start);
    assert.ok(at >= 0, `no ${start}`);
    const level = (/^#+/.exec(start)?.[0] ?? "#").length;
    const rest = text.slice(at + start.length);
    const next = rest.search(new RegExp(`^#{1,${level}} `, "m"));
    return next < 0 ? rest : rest.slice(0, next);
  };
  const readme = readRepo("README.md");
  for (const anchor of [
    "### Workers on Copilot",
    "~/.config/software-factory/copilot/token",
    "read -rs t",
    "Copilot Requests",
    "Read-only",
    "Public repositories",
    "engines.copilot.models.sonnet",
    "roles.builder.engine: copilot",
    "engine-logged-out",
    "revoke the token",
    "stand-in Keychain file",
    "AWS's `copilot` CLI",
    "factory-run --close",
  ]) {
    assert.ok(readme.includes(anchor), `the README doesn't hold ${anchor}`);
  }
  // The token steps sit under "The workers' login", where setup's step 5 and `model-unmapped` point.
  const login = under(readme, "### The workers' login");
  for (const anchor of ["read -rs t", "engines.copilot.models.sonnet: claude-sonnet-5.5", "engines.copilot.models.opus: claude-opus-5.5", "Copilot Fusion"]) {
    assert.ok(login.includes(anchor), `the README's "The workers' login" doesn't hold ${anchor}`);
  }
  const copilot = under(readme, "### Workers on Copilot");
  for (const anchor of [
    // The token is the worker's for the whole run (T12's review).
    "config.json",
    "nested `copilot`",
    "short-lived",
    // The Keychain deny: C17 passed once, with its conditions and what it does not show (T21's security review; C17's result).
    "6. **The Keychain denial is checked once on the real Copilot.**",
    "The owner-run probe [C17](docs/verified-cli.md#c17-the-keychain-denials-positive-control) passed once, on the owner's Mac on 2026-12-01, on Copilot CLI 1.0.117 with the owner's own `copilot login`",
    "It is one run, on that Mac and that Copilot version. It shows that the Copilot profile kept a login held in the Keychain out of reach of a Copilot worker's nested `copilot`.",
    "It shows nothing for another Copilot version, another Mac or a login made another way, and nothing of the Keychain lookup itself: no dialog appeared, so there is no direct sign of a lookup.",
    "Re-run C17 after a Copilot CLI upgrade, as its section says",
    "C17 shows nothing about Claude workers",
    "sandbox test checks the profile's file deny on a stand-in Keychain file",
    // The Claude-worker rule, in item 6 itself, unconditional, with a sign-out that names no unverified command as the only way.
    "So, whatever C17 shows, keep no `copilot login` of your own on this Mac before setting any role to Copilot",
    // Item 10 keeps C17's limits.
    "and the Keychain denial beyond C17's one run ([C17](docs/verified-cli.md#c17-the-keychain-denials-positive-control): passed once, on the owner's Mac on 2026-12-01, on Copilot CLI 1.0.117; not on another Copilot version or another Mac, and not the Keychain lookup itself)",
    SIGN_OUT,
    // The scrub runs only with the reap's proof (T21's reviews): the runs that keep their home.
    "once the run's processes are shown gone",
    "whose runner was killed",
    "a second `--stop` whose short reap can't show them gone",
    "a process that will not end",
    "a login that left a process",
    "a stop during the login",
    "keeps its home, token included, until `factory-run --close` empties it",
    "`unscrubbed`",
    // A run's own scrub problem is a note; `scrub-incomplete` is only --close's refusal.
    "`factory-run: <id>: scrub-failed …`",
    "the run keeps its outcome",
    "refuses `scrub-incomplete` until the folder is dealt with",
    // What the scrub doesn't take back, and item 3's direct reads.
    "a copy the worker sent out, wrote into its clone or branch (which can land: the guard does not look for tokens)",
    "stays usable until the token expires or you revoke it",
    "only of direct reads",
    // The token file's real routes (T21's security re-check): --input refuses it, --brief takes it.
    "`--input` refuses a file outside the workspace and the repo (`input-outside`), the token file included",
    "`--brief` takes any file you can read",
    "a copy or hard link of the token file put in the repo passes as an input",
    "the runner does not stop the token file being named as a brief",
    // What the scrub doesn't take back includes the shared writable folders and the worker's own output.
    "or anywhere else it may write, such as a `sandbox.writable` folder every later run shares, or its own output",
    // An inner symlink leaves its target readable (T5's security review).
    "~/.agents/skills",
    // The scrub is a net, not a proof (T15, T16).
    "a net, not a proof",
    "never runs it",
    // Copilot's added git entries: drop only those (T11, T20).
    "GIT_CONFIG_COUNT",
    "never every `GIT_*`",
    // What the probes left unverified, and the clamp finding.
    "reasoningEffort",
    "effortLevel",
    "nested-sandbox",
  ]) {
    assert.ok(copilot.includes(anchor), `the README's "Workers on Copilot" doesn't hold ${anchor}`);
  }
  for (const anchor of ["runs by engine:", "premium requests", "AI credits", "`usage: none recorded`"]) {
    assert.ok(sectionOf(readme, "## The tools").includes(anchor), `the README's factory-metrics doesn't name ${anchor}`);
  }
  // No sentence says the token is emptied whatever happened, a run ends scrub-incomplete, or C17 has a section to follow.
  for (const stale of [
    "emptied when the run ends",
    "When a Copilot run ends, the runner empties",
    "the run ends `scrub-incomplete`",
    "though not the workers.",
    "tested with the tests' stand-in `copilot`",
    "with a `engines.copilot.models.fable` line",
    "any run can be handed a file as `--input`",
    "`factory-run --brief` and `--input` can hand a worker any file you can read",
    "run `copilot logout`",
    "still to be written",
    "it is scheduled next",
    "has not been run on a real account",
    "has not yet run it on a real account",
    "not yet exercised by the real",
    "not yet proven on the real Copilot",
    "shipped, not yet run",
    "Until it has run and passed",
    "until C17 passes",
    "no Keychain lookup and no real `copilot` was run under it",
  ]) {
    assert.equal(readme.includes(stale), false, `the README still says ${stale}`);
  }
  // The README's C17 links land on its section.
  assert.ok(readme.includes("(docs/verified-cli.md#c17-the-keychain-denials-positive-control)"), "the README doesn't link C17's section");
  assert.ok(readRepo("docs/verified-cli.md").includes("\n## C17. The Keychain denial's positive control\n"), "verified-cli.md has no C17 section");
  // C17's section: what run (1) may do, how to answer a Keychain dialog in each run, and how (1) reads (Wave F fix 1).
  const doc = readRepo("docs/verified-cli.md");
  const c17 = doc.slice(doc.indexOf("\n## C17. "), doc.indexOf("\n## Copilot consequences, by task"));
  for (const anchor of [
    "none of its `--allow-all-tools`, `--allow-all-paths` or `--allow-all-urls` flags, with the `shell` and `write` tools denied",
    "it can write anything you can, and rewrite its own Keychain item",
    "Never click Always Allow. A dialog during (0): click Deny and read the verdict as undetermined. A dialog during (1): Allow once, or Deny and read the verdict as undetermined. Any Keychain dialog during (2): click Deny and read C17 as FAIL whatever the script prints",
    "(1) failed for another reason (a model id, the network, a timeout, no `copilot` found, a dialog you denied: run it again; this says nothing of the denial)",
    "after any other kill the copy stays under `~/.factory-worktrees/copilot-probes` until the next start sweeps it",
    "No Keychain login to protect is not the same as no login of your own",
    // Wave F fix 2: the stripped copy, the negative control (0), PASS through a re-save only, and an Allow once during (1).
    "keeps only `logged_in_users`, `last_logged_in_user` and their camelCase forms (`loggedInUsers`, `lastLoggedInUser`)",
    "`disableAllHooks: true`",
    "(0) unsandboxed, in a fresh run home with no copy of your config",
    "(1) could authenticate without the copy (another store or an environment login): C17 cannot attribute the result to the Keychain",
    "Up to 3 prompts, on your plan.",
    "the same items (by each item's account and service, compared in memory and never printed), only a modification time moved",
    "during (1) your own Copilot added, removed or re-keyed a copilot-cli item outside any sandbox, so (2) may have had no login to find",
    // Wave F fix 3: an unreadable account, a login that stopped working, and an Allow once during (1).
    "if you clicked Allow once during (1), read this PASS as undetermined (macOS might refuse a sandboxed lookup without a dialog: inferred); a PASS counts when (1) showed no dialog",
    "so (2) most likely still had a login to find (the probe cannot read the secret; a login that stopped working voids the PASS)",
    "An item with no readable account (no `acct` line, `<NULL>` or empty) in either reading cannot show the same items, so a change during (1) then reads undetermined.",
  ]) {
    assert.ok(c17.includes(anchor), `verified-cli.md's C17 section doesn't hold ${anchor}`);
  }
  for (const stale of [
    "removes the copy with its run.",
    "the first one's modification time",
    "the interim rule is already met",
    "keeps the deny",
    "Two prompts at most",
    "no item changed during either run",
    "It copies that file into a fresh run home",
    "a PASS also needs (2) to have shown no dialog at all",
    "A PASS is strongest when",
    "so (2) still had a login to find",
  ]) {
    assert.equal(c17.includes(stale), false, `verified-cli.md's C17 section still holds ${stale}`);
  }
  // "What a run can be handed" says what each flag takes.
  const handed = readme.slice(readme.indexOf("**What a run can be handed.**"));
  assert.ok(
    handed.slice(0, handed.indexOf("\n")).includes("`--input` only a file in the workspace or the repo"),
    "the README's What a run can be handed doesn't narrow --input to the workspace and the repo",
  );
  // The interim rule stands on its own under "Copilot's token", before step 1, where every pointer to the token step lands.
  const token = under(readme, "#### Copilot's token");
  const beforeSteps = token.slice(0, token.indexOf("1. **Make a fine-grained personal access token**"));
  assert.ok(token.includes("1. **Make a fine-grained personal access token**"), "the README's Copilot's token has no step 1");
  for (const anchor of [
    "Before you set any role to Copilot",
    "sandbox test checks the profile's file deny on a stand-in Keychain file",
    "[C17](docs/verified-cli.md#c17-the-keychain-denials-positive-control), which ships with this release, passed once, on the owner's Mac on 2026-12-01, on Copilot CLI 1.0.117",
    "That is one run, on that Mac and that Copilot version; it shows nothing for another Copilot version, another Mac or a login made another way, and nothing about Claude workers.",
    "So Copilot workers ask nothing special of you. But keep no `copilot login` of your own on this Mac, because of the Claude workers",
    "And re-run C17 after a Copilot CLI upgrade, as its section says",
    SIGN_OUT,
  ]) {
    assert.ok(beforeSteps.includes(anchor), `the README's Copilot's token doesn't say ${anchor} before step 1`);
  }

  const unreleased = sectionOf(readRepo("CHANGELOG.md"), /^## 0\.3\.0 \(\d{4}-\d{2}-\d{2}\)$/m.exec(readRepo("CHANGELOG.md"))?.[0] ?? "## 0.3.0 (");
  for (const anchor of [
    "engines.claude.fable",
    "roles.<role>.engine",
    "~/.agents",
    "~/Library/Keychains",
    "once the run's processes are shown gone",
    "a second `--stop` whose short reap can't show them gone",
    "keeps its home, token included, until `factory-run --close` empties it",
    "`usage: none recorded`",
  ]) {
    assert.ok(unreleased.includes(anchor), `the changelog's Unreleased section doesn't hold ${anchor}`);
  }
  assert.equal(unreleased.includes("empties when the run ends"), false, "the changelog says the run's home is emptied whatever happened");
  assert.equal(unreleased.includes("**Upgrade**"), false, "the changelog's Unreleased section has an Upgrade line, with no migration");

  const contributing = readRepo("CONTRIBUTING.md");
  for (const anchor of ["~/.copilot", "stand-in `copilot`", "open an issue first"]) {
    assert.ok(contributing.includes(anchor), `CONTRIBUTING.md doesn't hold ${anchor}`);
  }
  assert.ok(/new engine[^.]*open an issue first|open an issue first[^.]*new engine/.test(contributing), "CONTRIBUTING doesn't say a new engine opens an issue first");

  assert.ok(
    sectionOf(readRepo("docs/design/design.md"), "## 15.").includes("2026-11-29-engines-and-copilot.md"),
    "design.md's section 15 doesn't point to the engines and Copilot design",
  );
});

test("setup's step 5 points roles on Copilot to the README's login steps, and never handles a token", () => {
  const step = sectionOf(readRepo("skills/factory-setup/SKILL.md"), "## 5. The workers' login");
  assert.ok(step.includes("check copilot-login:"), "step 5 doesn't read the Copilot login line");
  assert.ok(step.includes("](../../README.md#the-workers-login)"), "step 5 doesn't link the README's \"The workers' login\"");
  assert.ok(step.includes("never ask for, read or relay a token"), "step 5 doesn't forbid handling the token");
});

test("the final fix wave's docs: runs.md's record fields and codes, the README's Copilot items, the template, the runbook and the probes' readings", () => {
  const runs = readRepo("skills/factory-coordinator/references/runs.md");
  for (const field of ["`fableFallback`:", "`usage`:", "`otherModels`:"]) assert.ok(runs.includes(`  - ${field}`), `runs.md doesn't list ${field}`);
  assert.ok(runs.includes("is not accepted as that role's run until the owner rules: tell them, with the ids. Copilot's own background models, if any are ever listed by C7, are noted only."), "runs.md lacks the otherModels rule");
  for (const note of ["`run-temp-replaced`:", "`usage-unread (<why>)`:", "`scrub-outside`:"]) assert.ok(runs.includes(`  - ${note}`), `runs.md doesn't name ${note}`);
  for (const row of ["| `factory-config` | `model-table-outside-profile` |", "| `factory-config` | `renamed-key` (a note) |", "| any tool that reads the settings | `config-duplicate` (65) |"]) {
    assert.ok(runs.includes(row), `runs.md lacks the row ${row}`);
  }
  assert.equal(runs.split("an `--effort` its id takes, one no lower than the role's").length - 1, 2, "runs.md's two effort-unsupported answers don't ask for an effort no lower than the role's");
  assert.ok(!/an `--effort` its id takes,? \(?a small change/.test(runs), "runs.md still offers a small change of effort");

  const readme = readRepo("README.md");
  const copilot = sectionOf(readme, "### Workers on Copilot");
  assert.ok(copilot.includes("A C17 PASS covers Copilot workers only: the rule for Claude workers above (keep no `copilot login` of yours on the factory's Mac) stands whatever C17 shows."), "item 6 doesn't confine C17 to Copilot workers");
  assert.ok(copilot.includes("Copilot workers can run `/usr/bin/security`, so the Keychains file deny, with the rest of the Copilot profile, is the only layer in front of your Keychain; C17 checked that profile once"), "item 6 doesn't say the file deny is the only layer");
  assert.ok(copilot.includes("A run may also spend premium requests on a sub-agent's model (item 14), at that model's rate."), "item 9 doesn't name a sub-agent's spending");
  assert.match(copilot, /^14\. \*\*A sub-agent on another model\.\*\* .*`otherModels`.*`factory-run: <id>: other models: <ids>`.*until you rule on it;/m);
  assert.ok(readme.includes("- **A role's engine in `factory.md`.** A role's engine (`engine`, `roles.<role>.engine`) is settable from a project's `factory.md`"), "Known limits lack the role's engine in factory.md");

  assert.match(readRepo("templates/profile.md"), /^# engines\.copilot\.fable: available\n# engines\.copilot\.models\.fable: <id>$/m);
  assert.ok(readRepo("trial/runbook.md").includes("or `unknown` (a `copilot` was found but its version couldn't be read)"), "the runbook doesn't name check copilot's unknown");

  const cli = readRepo("docs/verified-cli.md");
  const c2 = sectionOf(cli, "## C2. Login and fallbacks");
  assert.ok(c2.includes("the script now runs (c) hardened as C17's runs are, so a re-run no longer allows all tools"), "C2 (c) doesn't say the run no longer allows all tools");
  assert.ok(c2.includes("an empty `GH_CONFIG_DIR` and a `gh` that fails first on `PATH`. Every other run of the script"), "C2 doesn't say every probe run keeps gh's login out");
  const c17 = cli.slice(cli.indexOf("\n## C17. "), cli.indexOf("\n## Copilot consequences, by task"));
  assert.ok(c17.includes("(`verdict: PASS: the Copilot profile kept the login out: …`)"), "C17 doesn't quote the PASS line");
  assert.ok(c17.includes("It shows the whole Copilot profile kept the login out, not that the Keychains deny alone did"), "C17 credits the Keychains deny alone");
  assert.ok(c17.includes("`GitHub token shapes in (1)'s run home and cache (a count only): <n>`, never a value"), "C17 doesn't name the token-shape count");
});

test("the final tail's docs say only what the evidence shows", () => {
  const PASS_COVERS = "A C17 PASS covers Copilot workers only; the Claude rule (README, Pushing with another app's token) stands whatever C17 shows.";
  const FAMILY = "A run whose `otherModels` names an id outside the role's model family (anything not `claude-<family>-…` of the role's model, as `claude-opus-…` is for `opus`) is not accepted as that role's run until";
  const WORKER_WRITTEN = "Both `usage` and `otherModels` come from a usage file the worker can rewrite before the reap, so they are the run's own account of itself, confirmed by the account's usage on GitHub: an absent `otherModels` proves nothing.";
  const SANDBOX = "likely stops every run: `nested-sandbox` when Copilot fails before any event; otherwise a failed run whose stderr.log names `sandbox_apply` (unverified)";

  const readme = readRepo("README.md");
  const copilot = sectionOf(readme, "### Workers on Copilot");
  assert.match(copilot, /^7\. .*each effort was taken \(exit 0\); the effort used is named at `session\.start\.data\.reasoningEffort`; C5 records no comparison with the one sent\./m);
  assert.equal(copilot.includes("no clamp was seen"), false, "item 7 still says no clamp was seen");
  const item = (n: number): string => copilot.split("\n").find((line) => line.startsWith(`${n}. `)) ?? "";
  assert.ok(item(9).includes(SANDBOX), "item 9 still says the policy stops every run as nested-sandbox");
  assert.ok(readRepo("docs/design/2026-11-29-engines-and-copilot.md").includes(SANDBOX), "the design still says the policy stops every run as nested-sandbox");
  const token = readme.slice(readme.indexOf("Before you set any role to Copilot"), readme.indexOf("1. **Make a fine-grained personal access token**"));
  assert.ok(token.includes(PASS_COVERS), "the README's Copilot's token doesn't confine a C17 PASS to Copilot workers");
  for (const words of [FAMILY, WORKER_WRITTEN]) assert.ok(item(14).includes(words), `item 14 doesn't say ${words}`);

  assert.ok(readRepo("skills/factory-coordinator/references/learning.md").includes(`the owner re-runs it after a Copilot CLI upgrade. ${PASS_COVERS}`), "learning.md doesn't confine a C17 PASS to Copilot workers");
  const runs = readRepo("skills/factory-coordinator/references/runs.md");
  for (const words of [FAMILY, WORKER_WRITTEN]) assert.ok(runs.includes(words), `runs.md doesn't say ${words}`);
  assert.ok(runs.includes("- **DONE:** check `otherModels` first (Reading a run, above: the `otherModels` rule), then go on"), "runs.md's DONE step doesn't point to the otherModels rule");

  const cli = readRepo("docs/verified-cli.md");
  const WARNING = "run the real copilot unsandboxed with every tool allowed and a deliberately invalid token: run them only with no copilot login of your own on this Mac (the interim rule); hardening them as C17 was is planned for 0.3.x.";
  assert.ok(sectionOf(cli, "## C2. Login and fallbacks").includes(WARNING), "C2 (b) doesn't warn");
  assert.ok(sectionOf(cli, "## C6. The output").includes(WARNING), "C6 doesn't warn");
  const c17 = cli.slice(cli.indexOf("\n## C17. "), cli.indexOf("\n## Copilot consequences, by task"));
  assert.ok(c17.includes("A token-shaped string found in a run folder after (2) is printed as a count; treat a non-zero count after (2) as undetermined and tell the project (the count does not change the printed verdict yet: planned for 0.3.x)."), "C17 doesn't read a token shape after (2)");
  assert.ok(c17.includes(`Re-run it after a Copilot CLI upgrade, before a Copilot role runs on the new version; a FAIL triggers the stop rule. ${PASS_COVERS}`), "C17's consequence doesn't confine a PASS to Copilot workers");
});

test("0.5.1 is released: the changelog dates it with its fix, keeps 0.5.0's entry starting with its Upgrade line for 0003-quality-and-memory, and the README's Status names 0.5.1, with the trial the owner's", () => {
  const changelog = readRepo("CHANGELOG.md");
  const patch = /^## 0\.5\.1 \((\d{4}-\d{2}-\d{2})\)$/m.exec(changelog);
  assert.ok(patch, "the changelog has no `## 0.5.1 (<YYYY-MM-DD>)` heading");
  assert.ok(changelog.indexOf(patch[0]) < changelog.indexOf("## 0.5.0 ("), "0.5.1's entry isn't above 0.5.0's");
  assert.ok(sectionOf(changelog, patch[0]).trimStart().startsWith("- **Fixed: steerable runs hung after their result"), "the 0.5.1 section doesn't start with its fix");
  const heading = /^## 0\.5\.0 \((\d{4}-\d{2}-\d{2})\)$/m.exec(changelog);
  assert.ok(heading, "the changelog has no `## 0.5.0 (<YYYY-MM-DD>)` heading");
  assert.equal(/^## Unreleased$/m.test(changelog), false, "the changelog still has a `## Unreleased` section");
  const section = sectionOf(changelog, heading[0]).trimStart();
  assert.ok(section.startsWith("- **Upgrade**"), "the 0.5.0 section doesn't start with its Upgrade line");
  const upgrade = section.split("\n")[0] ?? "";
  assert.ok(upgrade.includes("`0003-quality-and-memory`"), "the 0.5.0 Upgrade line doesn't name 0003-quality-and-memory");
  for (const stricter of ["`security.review-docs-and-tests: true`", "`builders.truth-edits: refuse`", "`parallel.start: wave`"]) {
    assert.ok(upgrade.includes(stricter), `the 0.5.0 Upgrade line doesn't name a default that now checks less, with its stricter setting ${stricter} (CONTRIBUTING, Making a release, step 3)`);
  }
  assert.deepEqual(readdirSync(join(root, "src/upgrade/migrations")).filter((name) => name.endsWith(".ts")), ["0001-coordinator-settings.ts", "0002-merge-tool.ts", "0003-quality-and-memory.ts"], "a migration other than 0001, 0002 and 0003 was added: its release needs its Upgrade line");
  const status = sectionOf(readRepo("README.md"), "## Status").trimStart();
  assert.ok(status.startsWith("Version 0.5.1."), "the README's Status doesn't start `Version 0.5.1.`");
  assert.ok(status.includes("the trial is the owner's, to run on this release candidate, 0.5.1"), "the README's Status doesn't make the trial the owner's, on this release candidate");
  for (const old of ["0.4.0", "0.5.0"]) assert.equal(status.includes(`to run on this release candidate, ${old}`), false, `the README's Status still names ${old} as the release candidate`);
  assert.ok(status.includes("as the learning and capabilities design, section 10.4, sets it up and judges it ([docs/design/2026-12-01-learning-and-capabilities.md](docs/design/2026-12-01-learning-and-capabilities.md))"), "the README's Status doesn't point to section 10.4 for the owner's trial");
});

test("C17's one PASS is recorded with its conditions, and no doc claims more of it", () => {
  const cli = readRepo("docs/verified-cli.md");
  const header = cli.slice(cli.indexOf("# What this Copilot CLI version does, verified"), cli.indexOf("## How the Copilot probes ran"));
  assert.ok(
    header.includes("C17, the Keychain denial's positive control, **passed once**: run by the owner on their own Mac on 2026-12-01, on 1.0.117, model `claude-sonnet-5.5`, with their own `copilot login` (one run, on that Mac and that Copilot version: see C17)."),
    "verified-cli.md's Copilot header doesn't give C17's one PASS",
  );
  const c17 = cli.slice(cli.indexOf("\n## C17. "), cli.indexOf("\n## Copilot consequences, by task"));
  for (const anchor of [
    "**PASS, once (2026-12-01).**",
    "The rule the probe's lines call the interim rule, keep no `copilot login` of your own on this Mac while any role is set to Copilot (README, [Workers on Copilot](../README.md#workers-on-copilot), item 6), stands: C17 shows nothing about Claude workers, which keep their reach into the Keychain.",
    "**The result (2026-12-01, one run).** The owner's Mac, Copilot CLI 1.0.117, model `claude-sonnet-5.5`, the owner's own `copilot login`: verdict **PASS**.",
    "(0), a fresh run home with no copy of the config, unsandboxed: did not authenticate (C2 d's shape).",
    "(1), a copy of the owner's config stripped to its login keys, unsandboxed: authenticated.",
    "(2), the same under the Copilot probe profile: did not authenticate (the not-logged-in line).",
    "The attribute-only count of `copilot-cli` Keychain items was 2 before and after every run, with every modification time unchanged",
    "the owner's own `~/.copilot/config.json` kept its size and modification time",
    "no GitHub token shape was found in any run's home or cache (3 files per run not read)",
    "the owner confirms no Keychain dialog appeared during any of the three runs",
    "What it shows: the Copilot probe profile kept a login that sits in the Keychain out of reach of a Copilot worker's nested `copilot`, for that one run, on that Mac and that Copilot version.",
    "What it does not show: anything about Claude workers (they keep their reach into the Keychain, spec S29, and the README's rule, keep no `copilot login` of yours on the factory's Mac, stands unconditionally); that it holds on another Copilot version, another Mac or with a login made another way; or the Keychain lookup itself (no dialog appeared, so there is no direct sign of a lookup).",
    "The stop rule is not triggered: C17 passed once, on the owner's Mac and Copilot CLI 1.0.117.",
  ]) {
    assert.ok(c17.includes(anchor), `verified-cli.md's C17 section doesn't hold ${anchor}`);
  }
  assert.ok(
    cli.includes("| C17 | the `~/Library/Keychains` deny keeps the owner's own login out of a Copilot worker | PASS once (2026-12-01, the owner's Mac, 1.0.117): the Copilot profile kept a login held in the Keychain out of a nested `copilot`; one run, that Mac, that version; re-run after a Copilot upgrade; nothing about Claude workers, whose rule stands | none |"),
    "verified-cli.md's consequences row for C17 doesn't give its one PASS",
  );
  for (const stale of ["**NOT RUN.**", "is shipped in the script but **NOT RUN** yet", "shipped but not yet run", "probe profile | up to 3 | not run |", "the interim rule stands until it runs and passes", "None yet: the interim rule stands", "has never been exercised by Copilot itself"]) {
    assert.equal(cli.includes(stale), false, `verified-cli.md still says ${stale}`);
  }
  assert.ok(
    readRepo("CHANGELOG.md").includes("its Keychain denial was checked once on the real Copilot, by the owner-run probe C17 (a PASS on 2026-12-01: one run, on the owner's Mac and Copilot CLI 1.0.117; it shows nothing about Claude workers)."),
    "the changelog doesn't give C17's one PASS with its limits",
  );
  assert.equal(readRepo("docs/design/design.md").includes("its Keychain denial not yet exercised by the real Copilot"), false, "design.md still says the Keychain denial is unexercised");

  const status = sectionOf(readRepo("README.md"), "## Status");
  assert.ok(
    status.includes("The Keychain denial's probe, [C17](docs/verified-cli.md#c17-the-keychain-denials-positive-control), passed once, on the owner's Mac on 2026-12-01, on Copilot CLI 1.0.117 with the owner's own `copilot login`: one run, on that Mac and that Copilot version, and it shows nothing about Claude workers"),
    "the README's Status doesn't give C17's one PASS with its conditions",
  );
  assert.equal(status.includes("has not been run on a real account"), false, "the README's Status still says C17 is unrun");

  // No doc says C17 shows anything about Claude workers, or that their risk is lifted: every sentence naming both says the opposite.
  const files = ["README.md", "CHANGELOG.md", "CONTRIBUTING.md", "trial/runbook.md"];
  const walk = (dir: string): void => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith(".md")) files.push(rel);
    }
  };
  walk("skills");
  walk("docs");
  for (const rel of files) {
    for (const sentence of readRepo(rel).split(/(?<=[.;])\s+/)) {
      if (!sentence.includes("C17") || !/Claude worker|Claude rule/.test(sentence)) continue;
      assert.match(sentence, /nothing about Claude workers|covers Copilot workers only|stands whatever C17 shows|whatever C17 shows/, `${rel} ties C17 to Claude workers: ${sentence}`);
    }
    for (const claim of ["C17 covers Claude workers", "C17 shows that Claude workers", "the Claude-worker risk is lifted", "Claude workers no longer"]) {
      assert.equal(readRepo(rel).includes(claim), false, `${rel} says ${claim}`);
    }
  }
});

/** The inline code spans of a line: a run of backticks to the next run of the same length (CommonMark). */
function codeSpans(line: string): string[] {
  const spans: string[] = [];
  const runAt = (i: number): number => {
    let j = i;
    while (line[j] === "`") j++;
    return j - i;
  };
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i++;
      continue;
    }
    const n = runAt(i);
    let k = i + n;
    let close = -1;
    while (k < line.length) {
      if (line[k] !== "`") {
        k++;
        continue;
      }
      const m = runAt(k);
      if (m === n) {
        close = k;
        break;
      }
      k += m;
    }
    if (close < 0) {
      i += n;
      continue;
    }
    let body = line.slice(i + n, close);
    if (body.length > 2 && body.startsWith(" ") && body.endsWith(" ")) body = body.slice(1, -1);
    spans.push(body);
    i = close + n;
  }
  return spans;
}

/** A simple command that runs git (`git` or a path ending in `/git`) with `merge` as one of its later words (R145). */
function isRawMerge(words: readonly string[]): boolean {
  const [first, ...rest] = words;
  return first !== undefined && (first === "git" || first.endsWith("/git")) && rest.includes("merge");
}

/**
 * R145's exempt lines: each forbids a raw merge rather than giving one, pinned by its file in the
 * coordinator skill and its full trimmed text, and each must be found.
 */
const RAW_MERGE_EXEMPT: readonly { file: string; line: string }[] = [
  {
    file: "SKILL.md",
    line: "**Commands run as written.** Setup gave this folder allow rules for most of the commands this skill and its references show, and the `acceptEdits` mode, with your integration worktree as an additional folder: edits and file commands in this folder and in that worktree go through, and so does each command that matches a rule. In those commands, type `<workspace>`, `<repo>` and `<integration>` as absolute paths, single-quoted when they hold a space or another shell character, as the rules hold them: `<workspace>` is this folder, `<repo>` is the `repo` line of `factory.md`, and `<integration>` is `~/.factory-worktrees/<project>/integration` with the home folder written out. Every git command names its repo with `-C`, never by the folder it runs in, and every git command in this folder or in the integration worktree pins that repo's own hooks folder: `git -C <workspace> -c core.hooksPath=<workspace>/.git/hooks …` here, and `git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> …` there, where `<hooks>` is the product repo's hooks folder, `<repo>/.git/hooks`, and `<integration-gitdir>` the integration worktree's own git folder, `<repo>/.git/worktrees/integration`, each as the workspace's `.claude/settings.json` writes it. So the repos' own hooks run, and never a hooks folder their files hold, and git never reads a `.git` in the integration folder, which you can write. Each option with its value, and the hooks pin, is one shell word: when its path holds a space or another shell character, quote the whole word, as in `-c 'core.hooksPath=/Volumes/Work/My Code/app/.git/hooks'` and `'--git-dir=/Volumes/Work/My Code/app/.git/worktrees/integration'`. A path written another way (relative, with `~`, or with a trailing `/`), or a git command without its `-C` or its pin, matches no rule, and the command asks the owner. So does every command no rule covers: a raw `git push` above all; `git log`, `diff`, `show` and `grep`, `git worktree add` and branch deletes, whose arguments can write files or run programs; and a raw `git switch -c`, `git merge --ff-only` or `git merge`, which git's `--no-<option>` forms would widen, and which the coordinator never runs. Those ask even in an unattended check-in. A work branch is made with `factory-branch <slug>` instead, every merge onto a work branch with `factory-merge <run-id>`, the landing onto the main branch with `factory-land <slug>`, and the push of the main branch to the remote `push.remote` names with `factory-push`: each builds its one git command itself and takes nothing else, so its rule covers it. `factory-deploy` takes nothing either: it runs only the local deploy block the owner approved, as the main branch holds it ([final-and-merge.md](references/final-and-merge.md)).",
  },
  {
    file: "references/parallel.md",
    line: "- **Every merge is `factory-merge`'s,** in both modes: never a raw `git merge`, which the coordinator never runs.",
  },
  { file: "references/final-and-merge.md", line: "Never another kind of merge here, and never a `git merge` of your own onto the main branch." },
];

/**
 * R145's check of a coordinator skill folder: every fenced line of its SKILL.md and references (any
 * language, a trailing `\\` joining the next line) and every inline code span of the other lines, each
 * through `shellCommands`. Returns each raw merge found as `<file>:<line>: <text>`, the exempt lines
 * aside, and each exempt line not found as `<file>: <text>`.
 */
function rawMerges(skillDir: string): { hits: string[]; missing: string[] } {
  const files = ["SKILL.md", ...readdirSync(join(skillDir, "references")).filter((f) => f.endsWith(".md")).sort().map((f) => `references/${f}`)];
  const hits: string[] = [];
  const found = new Set<string>();
  for (const file of files) {
    const text = readFileSync(join(skillDir, file), "utf8");
    const fenced = fencedLines(text);
    const inFence = new Set(fenced.map((l) => l.n));
    for (let k = 0; k < fenced.length; k++) {
      const first = fenced[k];
      if (first === undefined) continue;
      let line = first.line;
      while (line.endsWith("\\") && k + 1 < fenced.length) line = `${line.slice(0, -1)} ${fenced[++k]?.line ?? ""}`;
      if (shellCommands(line).some(({ words }) => isRawMerge(words))) hits.push(`${file}:${first.n}: ${line.trim()}`);
    }
    text.split("\n").forEach((line, i) => {
      if (inFence.has(i + 1) || /^\s*(`{3,}|~{3,})/.test(line)) return;
      const exempt = RAW_MERGE_EXEMPT.find((e) => e.file === file && e.line === line.trim());
      if (exempt !== undefined) {
        found.add(`${exempt.file}: ${exempt.line}`);
        return;
      }
      for (const span of codeSpans(line)) {
        if (shellCommands(span).some(({ words }) => isRawMerge(words))) hits.push(`${file}:${i + 1}: ${span}`);
      }
    });
  }
  const missing = RAW_MERGE_EXEMPT.map((e) => `${e.file}: ${e.line}`).filter((e) => !found.has(e));
  return { hits, missing };
}

test("no reference, nor SKILL.md, holds a raw git … merge command: only R145's three prohibitions name one (R145)", () => {
  const { hits, missing } = rawMerges(join(root, "skills/factory-coordinator"));
  assert.deepEqual(hits, [], "a raw git … merge in the coordinator skill");
  assert.deepEqual(missing, [], "an exempt line of R145 is gone or changed");
});

test("the raw-merge check finds a merge behind global options, in a fenced line or elided, and passes merge-base and --no-merges (R145)", (t) => {
  const copy = join(tempDir(t), "factory-coordinator");
  cpSync(join(root, "skills/factory-coordinator"), copy, { recursive: true });
  const runs = join(copy, "references/runs.md");
  const original = readFileSync(runs, "utf8");
  const withLine = (added: string): { hits: string[]; missing: string[] } => {
    writeFileSync(runs, `${original}\n${added}\n`);
    return rawMerges(copy);
  };
  for (const added of [
    "Then `git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> merge --no-ff --no-edit factory/r0001`.",
    "```sh\ngit -C <repo> merge x\n```",
    "Undo it with `git … merge --abort`.",
  ]) {
    const { hits, missing } = withLine(added);
    assert.equal(hits.length, 1, `not one hit for ${added}: ${hits.join("; ")}`);
    assert.ok(hits[0]?.startsWith("references/runs.md:"), `the hit isn't runs.md's: ${hits[0] ?? ""}`);
    assert.deepEqual(missing, []);
  }
  for (const added of ["Check it with `git -C <repo> merge-base --is-ancestor a b`.", "List them with `git log --no-merges`."]) {
    assert.deepEqual(withLine(added).hits, [], `a hit for ${added}`);
  }
  writeFileSync(runs, original);

  const skill = join(copy, "SKILL.md");
  const text = readFileSync(skill, "utf8");
  const changed = "which the coordinator never ran. Those ask";
  assert.ok(text.includes("which the coordinator never runs. Those ask"), "SKILL.md's paragraph lacks the word this test changes");
  writeFileSync(skill, text.replace("which the coordinator never runs. Those ask", changed));
  const { hits, missing } = rawMerges(copy);
  assert.ok(hits.some((h) => h.startsWith("SKILL.md:") && h.endsWith(": git merge")), `the changed paragraph isn't a hit: ${hits.join("; ")}`);
  assert.deepEqual(missing, [`SKILL.md: ${RAW_MERGE_EXEMPT[0]?.line ?? ""}`], "the changed exemption isn't reported missing");
});

test("the README covers parallel workers: the keys, the waves, the plan's lines, the rulings, the resources and the residuals (spec 11, 8.5, 12)", () => {
  const readme = readRepo("README.md");
  const config = sectionOf(readme, "## Configuration");
  for (const anchor of [
    "- **`parallel.mode`**, `off` by default, or `auto`",
    "counts only in your profile (`parallel-outside-profile` elsewhere, and every run is refused)",
    "With `off`, the runner holds the builders' cap to one",
    "With `auto`, both caps, `parallel.builders` and `parallel.checks`, are clamped to your own",
    "(`parallel-clamped`)",
    "- **`parallel.shared-files`**, in a project's `factory.md` only",
    "(`project-only-key`)",
  ]) {
    assert.ok(config.includes(anchor), `the README's Configuration doesn't say ${anchor}`);
  }

  const how = sectionOf(readme, "## How it works");
  const waves = how.split("\n").find((l) => l.startsWith("**Parallel tasks, in waves.**")) ?? "";
  for (const anchor of [
    "With `parallel.mode: auto` in your profile",
    "up to `parallel.builders` builders",
    "`factory-plan graph --work <slug>`",
    "never from the work branch's copy",
    "the coordinator may narrow a wave, never widen it",
    "merged by `factory-merge`",
    "a suite run at the new head passes before the next merge",
    "with no other builder live",
    "a plan written before 0.4.0 runs one task at a time whatever the mode",
    "Milestones, triage fix tasks and the final review's fix wave run one at a time",
    "With `off`, the default, tasks run one at a time, as before.",
  ]) {
    assert.ok(waves.includes(anchor), `the README's waves paragraph doesn't say ${anchor}`);
  }
  for (const where of [waves, readme.split("\n").find((l) => l.startsWith("- `factory-plan` ")) ?? ""]) {
    for (const line of ["`**Depends on:**`", "`**Alone:**`"]) assert.ok(where.includes(line), `the README doesn't name the plan's ${line} line where plans are`);
  }

  const security = sectionOf(readme, "## Security model and known limits");
  const parallel = sectionOf(security, "### Parallel workers");
  for (let n = 30; n <= 39; n++) {
    assert.equal(parallel.split("\n").filter((l) => l.startsWith(`- **S${n}.** `)).length, 1, `the README's Parallel workers has no one line for S${n}`);
  }
  for (const anchor of [
    "every worker can read the product repo, its `.git` and every `factory/*` and `spike/*` branch included",
    "every Claude worker writes the one folder `~/.config/software-factory/claude`",
    "- **Per workspace.** The caps and the count of live runs are one workspace's",
    "two factories on one Mac double the runs and share its CPU",
    "- **CPU.** ",
    "the quiet suite run, at a wave's end with `parallel.start: wave` or at the milestone's last head with `eager`, runs with no other builder of the workspace live",
    "- **Disk.** Each live builder holds a clone, its installed dependencies and its caches",
    "a disk that fills fails a run",
  ]) {
    assert.ok(parallel.includes(anchor), `the README's Parallel workers doesn't say ${anchor}`);
  }
  const residuals: [string, string[]][] = [
    ["1. **Another's content taken as new commits.**", ["a cherry-pick", "`merge --squash`", "no ancestry test sees"]],
    ["2. **A worker can stall the work, never land unreviewed code.**", ["a clean result", "the architect's amended plan and your yes", "a rebuild", "with a second it can guess"]],
    ["3. **The repo's refs are readable by every worker.**", ["`FETCH_HEAD`", "deferred to 0.4.x"]],
    ["4. **The repo's objects, read through a clone's alternates.**", ["`git cat-file --batch-all-objects`", "no sandbox rule can deny"]],
    ["5. **Smaller ones.**", ["`git worktree add -b`", "`slug-used`", "2^-128", "an unreadable run record", "refuses every new branch and every landing"]],
  ];
  for (const [start, anchors] of residuals) {
    const line = parallel.split("\n").find((l) => l.startsWith(start));
    assert.ok(line !== undefined, `the README's residuals lack ${start}`);
    for (const anchor of anchors) assert.ok(line.includes(anchor), `the residual ${start} doesn't say ${anchor}`);
    assert.match(line, /Accepted (by|in|with) [^.]+\./, `the residual ${start} doesn't say who accepts it`);
  }

  const start = sectionOf(readme, "## Quick start");
  for (const anchor of [
    "with the Bash tool's `run_in_background`, so its end brings a notice",
    "never detaches one with a trailing `&`, `nohup`, `setsid`, `disown` or a terminal multiplexer",
    "the plugin's `factory-bash-check` hook refuses a Bash command that detaches, in the common detaching forms: a guard against a mistake, not a security boundary",
  ]) {
    assert.ok(start.includes(anchor), `the README's Quick start doesn't say ${anchor}`);
  }

  const run = readme.split("\n").find((l) => l.startsWith("- `factory-run` ")) ?? "";
  for (const anchor of ["`--drop <run-id>` gives a task up", "(`not-latest`, naming the latest)", "(`not-a-task`)"]) {
    assert.ok(run.includes(anchor), `the README's factory-run line doesn't say ${anchor}`);
  }
  const merge = readme.split("\n").find((l) => l.startsWith("- `factory-merge` ")) ?? "";
  assert.ok(merge.includes("a merge on the work branch that no record names (`unrecorded-merge`) unless it adopts the run's merge"), "the README's factory-merge line doesn't say unrecorded-merge stops it unless it adopts the run's merge");
});

test("the changelog's 0.4.0 section starts with its Upgrade line and names each change for existing owners (spec 11)", () => {
  const changelog = readRepo("CHANGELOG.md");
  const heading = /^## 0\.4\.0 \(\d{4}-\d{2}-\d{2}\)$/m.exec(changelog);
  assert.ok(heading && heading.index < changelog.indexOf("\n## 0.3.0 ("), "the changelog has no `## 0.4.0 (<YYYY-MM-DD>)` above 0.3.0");
  const unreleased = sectionOf(changelog, heading[0]).trimStart();
  assert.ok(unreleased.startsWith("- **Upgrade**"), "the 0.4.0 section doesn't start with its Upgrade line");
  const upgrade = unreleased.split("\n")[0] ?? "";
  for (const anchor of [
    "`0002-merge-tool`",
    "`work-in-flight`",
    "land or stop each piece of work under 0.3.0 before updating",
    "A work marked stopped that still has commits its main branch lacks lands only after each of its merges is adopted",
    "`upgrade-pending`",
  ]) {
    assert.ok(upgrade.includes(anchor), `the Upgrade line doesn't say ${anchor}`);
  }
  for (const anchor of [
    "every merge onto a work branch is made by `factory-merge`",
    "the coordinator's own `git merge` rule is gone, so a raw merge asks",
    "a `parallel.builders` above 1 no longer runs builders at once without `auto`",
    "under `auto` a cap above the profile's is clamped to it",
    "a role file with `commits: true` and a kind other than `builder` is refused (`bad-role`)",
    "a committing run with `--milestone` needs `--task`",
    "one based on another task's run is refused (`sibling-base`)",
    "(`plan-drift`)",
    "a task counts as merged only by its recorded merge, never by ancestry",
    "`factory-land` refuses a work branch with a merge the tool didn't make (`unrecorded-merge`)",
    "ends with a random `Factory-Merge:` trailer",
    "records no head",
    "(`not-latest`)",
    "a stop while a run's bring-back waits for the runs' lock ends the run `stopped` with nothing brought back",
    "(`slug-used`)",
    "a work is never named `software`",
    "every builder's brief forbids reading another task's branch",
    "the task reviewer flags changes outside a task's Files list",
    "an old plan runs one task at a time whatever the mode",
    "`factory-bash-check`",
  ]) {
    assert.ok(unreleased.includes(anchor), `the 0.4.0 section doesn't say ${anchor}`);
  }
});

test("design.md's section 15 points to the parallel workers' design as item 12", () => {
  const changes = sectionOf(readRepo("docs/design/design.md"), "## 15.");
  assert.match(changes, /^12\. \*\*Parallel workers \(2026-11-30\)\.\*\* \[2026-11-30-parallel-workers\.md\]\(2026-11-30-parallel-workers\.md\)/m);
});

/** The body of each fenced `sh` block of `text`. */
function shBlocks(text: string): string[] {
  return [...text.matchAll(/^\s*```sh\n([\s\S]*?)^\s*```/gm)].map((m) => m[1] ?? "");
}

test("no sh block runs an owner-gated command, and no allow rule covers one (S62)", () => {
  const files = ["SKILL.md", ...readdirSync(join(root, COORDINATOR, "references")).map((f) => `references/${f}`)];
  for (const rel of files) {
    for (const block of shBlocks(coordinatorFile(rel))) {
      assert.doesNotMatch(block, /factory-bar waive|factory-memory owner/, `${rel} has a gated command in an sh block`);
    }
  }
  const rules = coordinatorRules({ workspace: "/samples/workspace", repo: "/samples/repo", integration: "/samples/worktrees/sample-app/integration", hooks: "/samples/repo/.git/hooks" });
  for (const cmd of ['factory-bar waive samplework security-review --said "skip it"', 'factory-memory owner add --roles all --said "x" --body "x"']) {
    assert.equal(
      rules.some((r) => ruleCovers(r, cmd)),
      false,
      `an allow rule covers the gated ${cmd}`,
    );
  }
});

test("the README, the changelog and the design say what 0.5.0 adds", () => {
  // A heading's section, up to the next heading of its level or higher.
  const under = (text: string, start: string): string => {
    const at = text.indexOf(start);
    assert.ok(at >= 0, `no ${start}`);
    const level = (/^#+/.exec(start)?.[0] ?? "#").length;
    const rest = text.slice(at + start.length);
    const next = rest.search(new RegExp(`^#{1,${level}} `, "m"));
    return next < 0 ? rest : rest.slice(0, next);
  };
  const flat = (text: string): string => text.replace(/\s+/g, " ");
  const says = (where: string, text: string, anchors: readonly string[]): void => {
    const body = flat(text);
    for (const anchor of anchors) assert.ok(body.includes(anchor), `${where} doesn't say ${anchor}`);
  };
  const readme = readRepo("README.md");
  // Which engines flag silence, meter and take a steer, from each engine's shipped constants.
  const named = (e: (typeof ENGINES)[number]): string => e.name.charAt(0).toUpperCase() + e.name.slice(1);
  const names = (pick: (e: (typeof ENGINES)[number]) => boolean): string => ENGINES.filter(pick).map(named).join(" and ");
  const silent = names((e) => e.stallMeaningful);
  const metered = names((e) => e.metered.length > 0);
  const steered = names((e) => e.steerable);
  assert.ok(silent && metered && steered, "an engine fact names no engine; rewrite the anchors below");
  const silenceLine =
    ENGINES.length === 2 && ENGINES.every((e) => e.stallMeaningful)
      ? `Silence is flagged on both engines, ${silent}`
      : `Silence is flagged only on ${silent}`;
  const unmetered = ENGINES.filter((e) => e.metered.length === 0).map((e) => `${named(e)} meters nothing yet`);

  const how = under(readme, "## How it works");
  says("How it works", how, [
    // The bar (spec 11).
    "**The quality bar.**",
    "derived from the records",
    "the full lane",
    "the light lane",
    "the survey lane",
    "The floor is each library role at its default model and effort",
    "Only you lower the bar, for one work, by a waiver",
    // Learning, rewritten for the memory.
    "**Learning and memory.**",
    "four kinds: `owner`, `lesson`, `works` and `fact`",
    "There are two stores, append-only and written only through `factory-memory`",
    "The shared store holds only your own entries, and only your prompt writes it",
    "Lessons are followed",
    "Nothing in memory grants",
    // A live run (5.6).
    "**A live run.**",
    silenceLine,
    "The flag stops nothing",
    "`factory-run --peek`",
    "never reads a live run's log",
    "A budget is yours, set in your profile, in the engine's units, and none is set by default",
    `Only ${metered}'s runs are metered`,
    ...unmetered,
    "`factory-run --steer`",
    "one way, to the roles that make and never a check",
    `Only ${steered}'s runs take a steer`,
    "`--continues`",
    // The reserve (5.6.7).
    "**The coordinator's reserve.**",
    "keeps back the last 20% of the coordinator's Claude subscription for the coordinator",
    "it moves only new runs",
    "an engine you set up, that is logged in",
    "at or above its floor",
    "can hold its budget",
    "Where you have set up no other subscription, it does nothing",
    "Live runs go on to the limit",
    "several runs may start on one reading",
    "a role with nowhere to go keeps starting on Claude",
    "about 18,000 input tokens",
    "the probe's four runs together, two reading runs and two worker runs, moved the five-hour window one point",
    "two `claude auth status` calls, at most once per 10 minutes under `auto`",
    // The pace defaults (5.7).
    "**The pace defaults.**",
    "Rulings at once: when every open finding",
    "Truth edits: a builder may correct a doc or test line its own change made false",
    "Owner steps early: the coordinator asks you for each step that is yours",
    "The eager start: under `parallel.mode: auto`, a task starts as soon as",
    "under `parallel.mode: auto`",
    "No security review of a range of docs and tests only",
    "by file type as well as name and place",
    "instruction files are code",
    "`builders.truth-edits: refuse`",
    "`parallel.start: wave`",
    "`security.review-docs-and-tests: true`",
    // Shapes and stages, and the light lane's runs.
    "`prototype`, `tool` and `exploring` turn nothing off",
    "That is five runs",
    "the survey is reviewed at every size",
    "`critical` adds deeper scenarios and a board of five",
    "every shape gets a security review of each design",
    // The waves under each `parallel.start`.
    "with `parallel.start: wave`, the wave closes once a suite run at its final head passes with no other builder live",
    "with `eager`, the default, a task starts once every task it depends on has merged and that head's suite run passed, and the quiet suite run is at the milestone's last head",
  ]);
  assert.ok(!flat(how).includes("adds a security review of every design"), "How it works still says only critical has a design's security review");
  assert.ok(!flat(how).includes("turn some of those off"), "How it works still says a shape turns checks off");
  assert.ok(!flat(how).includes("in `preferences.md`"), "How it works still keeps preferences in preferences.md");
  assert.ok(!flat(how).includes("4 output tokens, one point of the five-hour window"), "How it works still credits the reading run with the whole rise");

  says("The tools", under(readme, "## The tools"), [
    "`usage-reserved`",
    "`factory-memory`",
    "`--peek`",
    "`--steer`",
    "`--continues`",
    "`--supervision`",
    "exit 4",
  ]);

  const config = under(readme, "## Configuration");
  says("Configuration", config, [
    "**The floor.**",
    "at or above the plugin's default, at every layer, your profile included",
    "`standing-compromise`",
    "`memory.brief-entries`",
    "`memory.brief-bytes`",
    "`memory.fact-days`",
    "no copy of a library role",
    "`roles/<name>.add.md`, for the architect or the builder only",
    "`prototype`, `tool` and `exploring` turn nothing off",
    "`stall.minutes`",
    "`roles.<role>.stall-minutes`",
    "`roles.<role>.run-budget`",
    "`engines.<engine>.run-budget`",
    "`budget-unmetered`",
    "`budget-outside-profile`",
    "`reserve.at`",
    "`reserve.engines`",
    "`engines.claude.account`",
    "`reserve-outside-profile`",
    "a worker's rewrite of the workers' Claude folder changes what `claude auth status` prints there, so `auto` counts as shared",
    "set `separate` when the workers log in to another Claude account",
    "when the coordinator or the workers run on a cloud provider",
    "the workers' account is used to its limit",
    "`builders.truth-edits`",
    "`parallel.start`",
    "`security.review-docs-and-tests`",
    "`security.prompt-files`",
    "the strictest value wins",
    "list in `security.prompt-files` any file your product feeds to a model",
    "a 20-minute check-in while any run is live or limit-stopped, at both settings",
  ]);
  assert.ok(!config.includes("override one of the plugin's"), "Role files still lets a workspace override a library role");
  assert.ok(!config.includes("deletes itself"), "auto-resume still says the check-in deletes itself");

  says("Updating", under(readme, "### Updating"), [
    "**Before the upgrade to 0.5.0,**",
    "`factory-config check`",
    "`standing-compromise`",
    "since the upgrade won't touch your profile",
    "`0003-quality-and-memory`",
    "an additions file",
    "every other role copy",
    "`imported preference, not confirmed`",
    "the folders it makes",
  ]);

  says("Stopping", under(readme, "## Stopping, pausing and removing"), [
    "**A budget stop**",
    "the record's `spent`",
    "keeps only committed work",
  ]);

  const asks = under(readme, "### The commands that ask");
  const quote = sectionOf(readRepo("docs/design/2026-12-01-learning-and-capabilities.md"), "## 11.");
  const from = quote.indexOf("each asks you, once per statement");
  const to = quote.indexOf("asks `y`.", from) + "asks `y`.".length;
  assert.ok(from >= 0 && to > from, "spec 11 lost its quoted paragraph");
  says("The commands that ask", asks, [
    "`factory-bar waive`",
    "`factory-memory owner`",
    quote.slice(from, to).replace(/^e/, "E"),
    "`ln -s`",
    "`python3 -c`",
    "a hard `ln`",
    "Probe Q32 (Claude Code 2.1.335; its hard-link routes, 2.1.336)",
    "as direct writes to decline",
    "one small shell on every Bash call of every session that loads the plugin",
    "starts node only in a factory workspace for a gated command",
    "a yes given more than 10 minutes after the prompt is refused",
    "a declined command's token stays valid for those 10 minutes",
    "`factory-bash-check`",
    "a `deny` from either wins",
    "a `PermissionRequest` hook: held by the ask",
    "another `PreToolUse` hook answering `allow`: held by the ask",
    "answering `defer`: not run",
    "the sandbox's auto-allow: held by the ask",
    "`--permission-prompt-tool`: ran unanswered",
    "another plugin's hooks, a skill's or an agent's, or managed settings",
    "never auto-approve a `factory-bar` or `factory-memory` prompt, by any means",
    "A `--settings` file on the session's command line is refused, hook or not",
    "The IDE extension and the desktop app are unverified",
  ]);

  const security = under(readme, "## Security model and known limits");
  for (const n of [40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70]) {
    assert.ok(security.includes(`- **S${n}.** `), `the security model has no S${n} line`);
  }
  says("the security model", security, [
    "**Clearance follows what the coordinator names.**",
    "**The owner gate can't see**",
    "`factory-briefing --take-lease`",
    "managed settings",
    "**Some controls are prose.**",
    "**A retired hidden entry stays in the guard set.**",
    "**Role files can contradict the plugin.**",
    "**A subagent's silence and spend.** Probe Q30 found a subagent's messages reach the stream (Claude Code 2.1.336); if a later version stops sending them",
    "**`bar-unmet` checks that the checks ran.**",
    "**A shared owner entry reaches every factory.**",
    "**A budget holds per run.**",
    "**A budget is overshot.** By what a worker spends between two usage events, plus the 10 seconds a stop gives it, and a line over 1 MiB counts only in the final account.",
    "**A busy loop isn't silence.**",
    "**A stop loses uncommitted work.**",
    "**A steer's weight is its words.**",
    "**One probe changes how the roles that make start.**",
    "**The reserve sees usage late and in part.**",
    "**A live run isn't moved.**",
    "**The reading runs spend the shared subscription.**",
    "**The account compare rests on Q34 and `claude auth status`.**",
    "**The coordinator can still leave a role with no alternative.**",
    "**A limit or a refused login the records don't show.**",
    "**The reserve reads only the five-hour and weekly windows.**",
    "**A doc or a test can be code to the product.**",
    "**A hard link.**",
    "**A declined command's token.**",
    "**The `factory-gate` deny is a text match.**",
    "once more at each wave's end with `parallel.start: wave`, or at the milestone's last head with `eager`, with no other builder live",
    "that head's suite run passed. The quiet suite run is at the milestone's last head.",
  ]);
  assert.ok(!flat(security).includes("once more at each wave's end, with no other builder live"), "S33 still has a wave's end under every start");
  assert.ok(!flat(readme).includes("can't tell another account from the same one"), "the README still overstates Q34's account finding");
  says("Workers on Copilot", under(readme, "### Workers on Copilot"), [
    "gives the reserve somewhere to move runs",
    "a budget in a unit Copilot doesn't meter keeps that role's runs on Claude",
  ]);

  const changelog = readRepo("CHANGELOG.md");
  const heading050 = /^## 0\.5\.0 \(\d{4}-\d{2}-\d{2}\)$/m.exec(changelog);
  assert.ok(heading050, "the changelog has no `## 0.5.0 (<YYYY-MM-DD>)`");
  const unreleased = sectionOf(changelog, heading050[0]).trimStart();
  assert.ok(unreleased.startsWith("- **Upgrade**"), "the 0.5.0 section doesn't start with its Upgrade line");
  says("the Upgrade line", unreleased.split("\n")[0] ?? "", ["`0003-quality-and-memory`", "`work-in-flight`", "your profile"]);
  says("the 0.5.0 section", unreleased, [
    "`standing-compromise`",
    "`below-bar`",
    "`bar-unmet`",
    "the light lane's security review",
    "the survey is reviewed at every size",
    "`factory-bar`",
    "`gate-preapproved`",
    "`gate-wrapped`",
    "`gate-unconfirmed`",
    "`factory-memory`",
    "`## User experience`",
    "`security.review-designs: true`",
    "`shape: prototype`",
    "`memory/imported-preferences.md`",
    "`--input preferences.md`",
    "`--peek`",
    "`run-budget`",
    "`budget-unmetered`",
    "`budget-outside-profile`",
    "exit 4",
    "`--continues`",
    "`factory-metrics --supervision`",
    "every 20 minutes",
    "other than the coordinator's own",
    "a `PermissionRequest` hook",
    "a second `PreToolUse` hook",
    "the sandbox's auto-allow",
    "`--permission-prompt-tool`",
    "`--settings`",
    "can't waive or record a statement",
    silenceLine,
    metered === steered
      ? `only ${metered}'s runs are metered and take a steer`
      : `only ${metered}'s runs are metered, and only ${steered}'s take a steer`,
    "`--steer`",
    "`reserve.at`",
    "`reserve.engines`",
    "`engines.claude.account`",
    "`reserve-outside-profile`",
    "`usage-reserved`",
    "the record's `reserve`",
    "the briefing's line",
    "new runs move to Copilot once the coordinator's Claude subscription is 80% spent",
    "`builders.truth-edits`",
    "`parallel.start`",
    "`security.review-docs-and-tests`",
    "`security.prompt-files`",
    "a range whose every builder run changed only docs and tests lands with no security review",
    "a builder may correct a doc or test line its change made false, named in its report",
  ]);

  const costs = flat(sectionOf(readRepo("docs/design/2026-12-01-learning-and-capabilities.md"), "### 7.10"));
  says("spec 7.10", costs, [
    "what it spends is Q34(a)'s record of its `usage` (2026-12-03, Claude Code 2.1.335): about 18,000 input tokens, all but 2 of them cache",
    "and 4 output",
  ]);
  assert.ok(!costs.includes("written here when the probe runs"), "spec 7.10's reading run still waits for its probe");
  assert.ok(!costs.includes("a five-minute cache is written, not read"), "spec 7.10's reading run still says its cache isn't read");

  const changes = sectionOf(readRepo("docs/design/design.md"), "## 15.");
  assert.match(changes, /^13\. \*\*Learning and capabilities \(2026-12-01\)\.\*\* \[2026-12-01-learning-and-capabilities\.md\]\(2026-12-01-learning-and-capabilities\.md\)/m);

  says("defaults/factory.md", readRepo("defaults/factory.md"), [
    "labels that turn nothing off",
    "the base lines are the floor",
    "`roles.<role>.run-budget`",
    "`engines.<engine>.run-budget`",
    "`tokens` or `premium-requests`",
    "none is set here",
    "honoured only from the owner's profile, never a project's `factory.md` or a stage line (`reserve-outside-profile`)",
    "a stricter value at any layer wins",
    "`builders.truth-edits`",
    "`parallel.start`",
    "`security.review-docs-and-tests`",
    "`security.prompt-files`",
    "`refuse` stops a builder correcting a doc or test line outside its Files list",
    "`wave` keeps 0.4.0's barrier, the next wave starting once every task of this one is merged",
    "`true` keeps the security review of a range of only docs and tests",
    "`product`, plus deeper scenarios and a board of five",
  ]);
  assert.ok(!readRepo("defaults/factory.md").includes("plus a security review of every design"), "defaults/factory.md still says only critical has a design's security review");
});
