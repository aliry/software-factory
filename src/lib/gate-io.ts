import { closeSync, openSync, readFileSync, readSync, writeSync } from "node:fs";
import { FactoryError } from "./errors.ts";
import { escapeControls } from "./escape.ts";
import { GATE_TAIL } from "./owner-gate.ts";
import type { GateIo, TtyIo } from "./owner-gate.ts";
import { layout } from "./paths.ts";
import { runOk } from "./proc.ts";

/**
 * The owner gate's real reads (spec 5.4), for every owner-gated command: `ps`, the process, HOME,
 * the clock, the settings files and `/dev/tty`. A settings file that isn't there is no file; one
 * that is there and can't be read (a folder, a link loop, no permission) is `gate-preapproved` (65),
 * since the gate can't see what it lets the session approve.
 */
export function realGateIo(env: NodeJS.ProcessEnv, cwd: string): GateIo {
  return {
    cwd,
    ps: () =>
      runOk("/bin/ps", ["-ww", "-ax", "-o", "pid=,ppid=,tty=,etime=,command="], { env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }).stdout,
    selfPid: process.pid,
    home: layout(env).home,
    nowMs: () => Date.now(),
    readText: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return undefined;
        throw new FactoryError(
          "gate-preapproved",
          `${escapeControls(path)} can't be read (${escapeControls(code ?? String(e))}), so the gate can't tell what it lets this session approve without the owner; ${GATE_TAIL}`,
          65,
        );
      }
    },
    openTty: (): TtyIo | undefined => {
      let fd: number;
      try {
        fd = openSync("/dev/tty", "r+");
      } catch {
        return undefined;
      }
      return {
        write: (s) => {
          writeSync(fd, s);
        },
        readLine: () => {
          const bytes: number[] = [];
          const one = Buffer.alloc(1);
          for (;;) {
            let n: number;
            try {
              n = readSync(fd, one, 0, 1, null);
            } catch {
              return undefined;
            }
            if (n === 0) return bytes.length === 0 ? undefined : Buffer.from(bytes).toString("utf8");
            if (one[0] === 0x0a) return Buffer.from(bytes).toString("utf8");
            bytes.push(one[0] ?? 0);
          }
        },
        close: () => closeSync(fd),
      };
    },
  };
}
