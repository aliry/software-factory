import type { Proc, TtyIo } from "../../src/lib/owner-gate.ts";

/*
 * The owner gate's fakes, shared by the tests of each gated tool: process-table rows in the forms
 * Q33's chain records (docs/verified-cli.md, Q33; Q19), `ps`' text for them, and a terminal that
 * answers one line.
 */

export const proc = (pid: number, ppid: number, tty: string, etimeS: number, command: string): Proc => ({ pid, ppid, tty, etimeS, command });

/** `ps -o etime`'s form of `s` seconds: `[[dd-]hh:]mm:ss`. */
export function etime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number): string => String(n).padStart(2, "0");
  const hms = `${two(h)}:${two(m)}:${two(s % 60)}`;
  return d > 0 ? `${d}-${hms}` : h > 0 ? hms : `${two(m)}:${two(s % 60)}`;
}

/** `table` as `ps -A -o pid=,ppid=,tty=,etime=,command=` prints it. */
export function psText(table: Proc[]): string {
  return `${table.map((x) => `${String(x.pid).padStart(5)} ${String(x.ppid).padStart(5)} ${x.tty.padEnd(8)} ${etime(x.etimeS).padStart(11)} ${x.command}`).join("\n")}\n`;
}

/**
 * The tables for a gated call of `words` (`factory-bar waive x`) whose node runs `self`: the
 * session's Claude Code process, the Bash tool's shell (`zsh -c -l …`), and the tool. `direct`: the
 * tool under the Bash tool's shell; `ownTerminal`: under the owner's login shell; `wrapped`: with
 * `timeout 30` between.
 */
export function gateTables(words: string, self: string) {
  const LAUNCHD = proc(1, 0, "??", 99999, "/sbin/launchd");
  const TERMINAL = proc(400, 1, "??", 9000, "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal");
  const LOGIN = proc(450, 400, "ttys003", 8000, "login -pf someone");
  const ZSH = proc(500, 450, "ttys003", 8000, "-zsh");
  const CLAUDE = proc(800, 500, "ttys003", 600, "claude");
  const SHELL = proc(900, 800, "ttys003", 1, `/bin/zsh -c -l source ~/.claude/shell-snapshots/snapshot-zsh.sh && eval '${words}' < /dev/null`);
  const SELF = proc(950, 900, "ttys003", 0, self);
  const BASE = [LAUNCHD, TERMINAL, LOGIN, ZSH, CLAUDE];
  return {
    LAUNCHD,
    TERMINAL,
    LOGIN,
    ZSH,
    CLAUDE,
    SHELL,
    SELF,
    BASE,
    direct: [...BASE, SHELL, SELF],
    ownTerminal: [LAUNCHD, TERMINAL, LOGIN, ZSH, { ...SELF, ppid: 500 }],
    wrapped: [...BASE, SHELL, proc(930, 900, "ttys003", 0, `timeout 30 ${words}`), { ...SELF, ppid: 930 }],
  };
}

/** A terminal that answers `answer` to every read, and keeps what was written to it. */
export class FakeTty implements TtyIo {
  out = "";
  closed = false;
  reads = 0;
  answer: string | undefined;
  constructor(answer: string | undefined) {
    this.answer = answer;
  }
  write(s: string): void {
    this.out += s;
  }
  readLine(): string | undefined {
    this.reads++;
    return this.answer;
  }
  close(): void {
    this.closed = true;
  }
}
