import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseConfigArgs } from "../src/config/cli.ts";
import { PROJECT_NAME } from "../src/config/resolve.ts";
import { parseGuardArgs } from "../src/guard/cli.ts";
import { parseInitArgs } from "../src/init/cli.ts";
import { parseMetricsArgs } from "../src/metrics/cli.ts";
import { MILESTONE_ID, ROLE_NAME, RUN_ID_FORM, parseRunArgs } from "../src/run/args.ts";
import { tempDir } from "./helpers/tmp.ts";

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
  dir: "/samples/dir",
  file: "/samples/file.md",
  brief: "briefs/sample.md",
  path: "/samples/input.md",
  role: "builder",
  milestone: "M1",
  id: "M1",
  "run-id": "r0001",
  base: "HEAD~1",
  head: "HEAD",
  range: "main..HEAD",
  model: "opus",
  effort: "high",
  key: "autonomy",
};

/** `bin/factory-briefing`'s usage line, which the mirror below follows (a test holds them equal). */
const BRIEFING_USAGE = "usage: factory-briefing [--hook] [--workspace <dir>]";

/** The factory's tools, each with the parser its CLI uses. A tool not listed here fails the check. */
const PARSERS: Record<string, (argv: string[]) => unknown> = {
  "factory-run": (argv) => parseRunArgs(argv, "/samples/workspace"),
  "factory-init": parseInitArgs,
  "factory-guard": parseGuardArgs,
  "factory-config": parseConfigArgs,
  "factory-metrics": parseMetricsArgs,
  // bash, with no parser to import: this mirrors BRIEFING_USAGE.
  "factory-briefing": (argv) => {
    const { values } = parseArgs({
      args: argv,
      options: { hook: { type: "boolean" }, workspace: { type: "string" } },
      strict: true,
      allowPositionals: false,
    });
    if (values.workspace === "") throw new Error("--workspace is empty");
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
});

test("every command line in a fenced block of skills/ or roles/ parses", () => {
  const files = [...markdownFiles("skills"), ...markdownFiles("roles")];
  const { checked, failures } = checkCommandLines(files);
  assert.deepEqual(failures, []);
  assert.ok(checked > 0, "no command line was found in skills/ or roles/");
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
  ]) {
    assert.ok(body.includes(anchor), `the setup skill doesn't say ${anchor}`);
  }
  // The login runs in the owner's own terminal, never through the session, and its check is init's.
  for (const gone of ["! <command>", "env -i"]) {
    assert.equal(body.includes(gone), false, `the setup skill still says ${gone}`);
  }
});
