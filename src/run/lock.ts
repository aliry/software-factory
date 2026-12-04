import { linkSync, lstatSync, mkdirSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { pause } from "./clone.ts";
import { pidAlive } from "./status.ts";

/** How long `withLock` waits for another runner's lock before it gives up (`lock-busy`). */
const LOCK_WAIT_MS = 30_000;

/** The lock file as it is now: its holder's pid (NaN when it holds no pid) and its inode; undefined when absent. */
function holder(lock: string): { pid: number; ino: number } | undefined {
  try {
    const ino = lstatSync(lock).ino;
    const text = readFileSync(lock, "utf8").trim();
    return { pid: /^\d+$/.test(text) ? Number(text) : NaN, ino };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/**
 * Removes the lock `seen`, whose holder is dead, unless it changed meanwhile; false when another
 * runner is doing it. Only one runner does it for a given lock file: the one that makes
 * `<lock>.<inode>.takeover` (mkdir is exclusive). It reads the lock again under that guard and
 * removes it only if it is still the same file with the same dead pid, so a runner never removes
 * a lock another runner has just made. A runner killed while it holds the guard leaves the lock
 * stuck: the others then give up with `lock-busy`, which names both, rather than guess.
 */
function takeOver(lock: string, seen: { pid: number; ino: number }): boolean {
  const guard = `${lock}.${seen.ino}.takeover`;
  try {
    mkdirSync(guard);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
  try {
    const now = holder(lock);
    if (now && now.ino === seen.ino && Object.is(now.pid, seen.pid)) unlinkSync(lock);
    return true;
  } finally {
    rmdirSync(guard);
  }
}

/**
 * Runs `fn` holding `<dir>/.lock`, and returns what it returns. The lock is made exclusively,
 * already holding this process's pid: a temp file with the pid is hard-linked to `.lock`, which
 * fails when it exists, just as an `O_EXCL` open would, and no reader ever sees it empty. A lock
 * whose pid is dead is taken over (`takeOver`); a live one is waited for, at most `waitMs`, then
 * refused (`lock-busy`, 75), the message naming the folder by `label` (`waivers/<project>`, `memory`;
 * the runs' by default). `fn` is synchronous, so a signal handler can't run while it holds the
 * lock: the signal waits for it.
 */
export function withLock<T>(dir: string, fn: () => T, waitMs = LOCK_WAIT_MS, label = "runs"): T {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, ".lock");
  const mine = `${lock}.${process.pid}.tmp`;
  writeFileSync(mine, `${process.pid}\n`);
  let ino: number;
  try {
    const deadline = Date.now() + waitMs;
    for (;;) {
      try {
        linkSync(mine, lock);
        ino = lstatSync(lock).ino;
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      const seen = holder(lock);
      if (seen === undefined) continue;
      if (!pidAlive(seen.pid) && takeOver(lock, seen)) continue;
      if (Date.now() >= deadline) {
        const held = `${label}/.lock is held by pid ${String(seen.pid)} for over ${waitMs / 1000} s`;
        const fix =
          label === "runs"
            ? "a factory-run may be starting, or a --close may be scrubbing: if neither is, remove it (and any runs/.lock.*.takeover folder)"
            : `another factory tool may be writing there: if none is, remove it (and any ${label}/.lock.*.takeover folder)`;
        throw new FactoryError("lock-busy", `${held}; ${fix}`, 75);
      }
      pause(20);
    }
  } finally {
    rmSync(mine, { force: true });
  }
  try {
    return fn();
  } finally {
    // Only this runner's own lock: never one another runner made after taking this one over.
    const now = holder(lock);
    if (now && now.ino === ino && now.pid === process.pid) unlinkSync(lock);
  }
}
