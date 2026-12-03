/**
 * `factory-bash-check`: a Claude Code `PreToolUse` hook for the Bash tool, run only in a factory
 * workspace (its `bin/` shim decides that before node starts). It reads the hook's JSON on stdin and
 * refuses, with exit 2 and one line on stderr, a command that detaches: a detached command ends
 * without a completion notice, so its result waits unseen. The coordinator starts such commands
 * with the Bash tool's `run_in_background` instead (the coordinator skill's rule).
 *
 * This is a guard against a mistake, not a security boundary, so it fails open: input it can't
 * read is allowed, with a note on stderr, and the shell's grammar is only approximated. It refuses
 * the common detaching forms, not every one: a command the shell builds as it runs, as from a
 * variable (`N=nohup; $N make`), is beyond what a lexer can see.
 */

import { readFileSync } from "node:fs";

/**
 * Words that only wrap the command after them, the command they run a later word: each with its
 * options that take their value as the next word, and how many plain words (`timeout`'s duration)
 * come before the command.
 */
const WRAPPERS: ReadonlyMap<string, { valued: ReadonlySet<string>; before: number }> = new Map(
  (
    [
      ["env", ["-u", "-C", "-P", "--unset", "--chdir"]],
      ["command", []],
      ["exec", ["-a"]],
      ["nice", ["-n", "--adjustment"]],
      ["time", ["-f", "-o", "--format", "--output"]],
      ["sudo", ["-u", "-g", "-C", "-D", "-h", "-p", "-R", "-r", "-T", "-U", "--user", "--group", "--host", "--prompt"]],
      ["builtin", []],
      ["nocorrect", []],
      ["noglob", []],
      ["timeout", ["-s", "-k", "--signal", "--kill-after"], 1],
      ["xargs", ["-I", "-E", "-L", "-n", "-P", "-s", "-J", "-R", "-S", "-d", "-a", "--arg-file", "--delimiter"]],
      ["stdbuf", ["-i", "-o", "-e", "--input", "--output", "--error"]],
      ["caffeinate", ["-t", "-w"]],
    ] as const
  ).map(([name, valued, before]) => [name, { valued: new Set<string>(valued), before: before ?? 0 }]),
);

/** Shells whose `-c` runs its string as commands. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/** Words after which a new command starts. */
const COMMAND_START = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{", "("]);

/** Commands that detach what they run, by their own name. */
const DETACHERS = new Set(["nohup", "setsid", "disown"]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

interface Token {
  /** A word, its quotes and escapes taken off. */
  word?: string;
  /** A control operator: `;`, `&`, `&&`, `||`, `|`, `|&`, `(`, `)`, or a newline. */
  op?: string;
}

/**
 * Splits `command` into words and control operators, roughly as sh does: quotes and backslashes
 * are honoured, a `#` at a word's start begins a comment, a here-document's body is skipped, and a
 * redirection's `&` (`>&`, `<&`, `&>`, `&>>`) stays in its word. `$(( … ))` arithmetic is one
 * word, and a `$( … )` substitution is read as a group of its own commands.
 */
function tokens(command: string): Token[] {
  const out: Token[] = [];
  const heredocs: { tag: string; strip: boolean }[] = [];
  const n = command.length;
  let word = "";
  let inWord = false;
  let i = 0;
  const flush = (): void => {
    if (inWord) out.push({ word });
    word = "";
    inWord = false;
  };
  const op = (o: string, width: number): void => {
    flush();
    out.push({ op: o });
    i += width;
  };
  while (i < n) {
    const c = command[i] ?? "";
    const next = command[i + 1] ?? "";
    if (c === "\\") {
      if (next !== "\n") {
        word += next;
        inWord = true;
      }
      i += 2;
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end < 0 ? n : end;
      word += command.slice(i + 1, stop);
      inWord = true;
      i = stop + 1;
    } else if (c === '"') {
      i++;
      while (i < n && command[i] !== '"') {
        if (command[i] === "\\" && i + 1 < n) i++;
        word += command[i] ?? "";
        i++;
      }
      inWord = true;
      i++;
    } else if (command.startsWith("$((", i)) {
      const end = command.indexOf("))", i + 3);
      const stop = end < 0 ? n : end + 2;
      word += command.slice(i, stop);
      inWord = true;
      i = stop;
    } else if (c === "$" && next === "(") {
      op("(", 2);
    } else if (c === "#" && !inWord) {
      while (i < n && command[i] !== "\n") i++;
    } else if (c === " " || c === "\t") {
      flush();
      i++;
    } else if (c === "\n") {
      op("\n", 1);
      // Each pending here-document's body runs to its closing line, and holds no commands.
      for (const doc of heredocs.splice(0)) {
        while (i < n) {
          const eol = command.indexOf("\n", i);
          const lineEnd = eol < 0 ? n : eol;
          const line = command.slice(i, lineEnd);
          i = lineEnd + 1;
          if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.tag) break;
        }
      }
    } else if (c === "<" && next === "<" && command[i + 2] !== "<") {
      flush();
      let j = i + 2;
      const strip = command[j] === "-";
      if (strip) j++;
      while (command[j] === " " || command[j] === "\t") j++;
      let tag = "";
      while (j < n && !/[\s;&|<>()]/.test(command[j] ?? "")) {
        const d = command[j] ?? "";
        if (d !== "'" && d !== '"' && d !== "\\") tag += d;
        j++;
      }
      if (tag !== "") heredocs.push({ tag, strip });
      i = j;
    } else if (c === "&" && next === "&") {
      op("&&", 2);
    } else if (c === "&" && next === ">") {
      const width = command[i + 2] === ">" ? 3 : 2;
      word += command.slice(i, i + width);
      inWord = true;
      i += width;
    } else if (c === "&" && inWord && /[<>]$/.test(word)) {
      word += c;
      i++;
    } else if (c === "&") {
      op("&", 1);
    } else if (c === "|") {
      if (next === "|") op("||", 2);
      else if (next === "&") op("|&", 2);
      else op("|", 1);
    } else if (c === ";" || c === "(" || c === ")") {
      op(c, 1);
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  flush();
  return out;
}

const basename = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

/** The string a shell's `-c` runs, among its `args`: the first plain word after its options, one of them `-c`. */
function shellString(args: string[]): string | undefined {
  let c = false;
  for (let j = 0; j < args.length; j++) {
    const a = args[j] ?? "";
    if (a === "--" || a === "-") return c ? args[j + 1] : undefined;
    if (!/^[-+]/.test(a)) return c ? a : undefined;
    if (/^[-+][oO]$/.test(a) || a === "--rcfile" || a === "--init-file") j++;
    else if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) c = true;
  }
  return undefined;
}

/** What in one simple command, `words`, detaches, if anything does. */
function detachingCommand(words: string[]): string | undefined {
  let k = 0;
  while (k < words.length) {
    const w = words[k] ?? "";
    if (ASSIGNMENT.test(w) || COMMAND_START.has(w)) {
      k++;
      continue;
    }
    const name = basename(w);
    const wrapper = WRAPPERS.get(name);
    if (wrapper === undefined) break;
    k++;
    // A wrapper's own options (with their values), and env's assignments, come before the command it runs.
    while (k < words.length && (/^-/.test(words[k] ?? "") || ASSIGNMENT.test(words[k] ?? ""))) {
      const opt = words[k] ?? "";
      k++;
      if (opt === "--") break;
      // env -S splits its string into the command and its arguments.
      if (name === "env" && (opt === "-S" || opt === "--split-string")) {
        const found = detaching(words[k] ?? "");
        if (found !== undefined) return found;
        k++;
      } else if (name === "env" && (/^-S./.test(opt) || opt.startsWith("--split-string="))) {
        const found = detaching(opt.startsWith("-S") ? opt.slice(2) : opt.slice("--split-string=".length));
        if (found !== undefined) return found;
      } else if (wrapper.valued.has(opt)) {
        k++;
      }
    }
    k += wrapper.before;
  }
  const name = basename(words[k] ?? "");
  const args = words.slice(k + 1);
  if (DETACHERS.has(name)) return `\`${name}\``;
  if (name === "eval") return detaching(args.join(" "));
  if (SHELLS.has(name)) {
    const inner = shellString(args);
    return inner === undefined ? undefined : detaching(inner);
  }
  if (name === "screen" && args.some((a) => /^-[A-Za-z]*[dD]/.test(a))) return "`screen -d`";
  if (name === "tmux") {
    let j = 0;
    // tmux's own options come before its subcommand; -L, -S, -f, -c and -T take a value.
    while (j < args.length && (args[j] ?? "").startsWith("-")) j += /^-[LSfcT]$/.test(args[j] ?? "") ? 2 : 1;
    const sub = args[j] ?? "";
    const rest = args.slice(j + 1);
    if (sub === "detach" || sub === "detach-client") return "`tmux detach`";
    if ((sub === "new-session" || sub === "new") && rest.some((a) => /^-[A-Za-z]*d/.test(a))) return "`tmux new -d`";
    if ((sub === "run-shell" || sub === "run") && rest.some((a) => /^-[A-Za-z]*b/.test(a))) return "`tmux run-shell -b`";
    if ((sub === "new-window" || sub === "neww") && rest.some((a) => /^-[A-Za-z]*d/.test(a))) return "`tmux new-window -d`";
    if ((sub === "split-window" || sub === "splitw") && rest.some((a) => /^-[A-Za-z]*d/.test(a))) return "`tmux split-window -d`";
  }
  return undefined;
}

/**
 * What in `command` detaches, as a short phrase, or `undefined` when nothing does: a control
 * operator `&` outside quotes (not part of `&&`, `>&`, `<&`, `&>` or `|&`), or a command word
 * `nohup`, `setsid` or `disown`, `screen` with a detaching flag, or `tmux` with a detaching
 * subcommand or flag; each also behind a wrapper (`env`, `exec`, `timeout`, `xargs`, `stdbuf`,
 * `caffeinate` and the rest of `WRAPPERS`, past their options), in `env -S`'s string, in a shell's
 * `-c` string, and in `eval`'s words.
 */
export function detaching(command: string): string | undefined {
  let words: string[] = [];
  for (const t of [...tokens(command), { op: "\n" }]) {
    if (t.word !== undefined) {
      words.push(t.word);
      continue;
    }
    if (t.op === "&") return "a trailing `&`";
    const found = words.length > 0 ? detachingCommand(words) : undefined;
    if (found !== undefined) return found;
    words = [];
  }
  return undefined;
}

/** The hook: exit 2 with one line on stderr for a command that detaches, else exit 0. */
function main(): number {
  let command: unknown;
  try {
    const input: unknown = JSON.parse(readFileSync(0, "utf8"));
    const toolInput = typeof input === "object" && input !== null ? (input as Record<string, unknown>)["tool_input"] : undefined;
    command = typeof toolInput === "object" && toolInput !== null ? (toolInput as Record<string, unknown>)["command"] : undefined;
  } catch {
    process.stderr.write("factory-bash-check: the hook's input isn't JSON; the command is allowed\n");
    return 0;
  }
  if (typeof command !== "string") {
    process.stderr.write("factory-bash-check: the hook's input names no Bash command; it is allowed\n");
    return 0;
  }
  const found = detaching(command);
  if (found === undefined) return 0;
  process.stderr.write(
    `factory-bash-check: ${found} detaches the command, so its end gives no notice: start it with the Bash tool's run_in_background instead\n`,
  );
  return 2;
}

if (import.meta.main) {
  try {
    process.exitCode = main();
  } catch (e) {
    process.stderr.write(`factory-bash-check: ${e instanceof Error ? e.message : String(e)}; the command is allowed\n`);
    process.exitCode = 0;
  }
}
