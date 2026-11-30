import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import type { Stats } from "node:fs";

/** Why `readBounded` gave no text: a code, and the errno when the file couldn't be opened or read. */
export type BoundedFailure =
  | { why: "missing" | "link" | "not-regular" | "too-large" }
  | { why: "refused"; refusal: string }
  | { why: "unreadable"; errno: string };

/**
 * The text (UTF-8) of the regular file at `path`, at most `maxBytes` of it, or why not. It is
 * opened `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, so a link is `link` and a FIFO can't hang it, then
 * `fstat`-checked on the open file: anything but a regular file is `not-regular`, and `check`'s
 * answer, when it gives one, is `refused` before a byte is read. A file of more than `maxBytes`
 * is `too-large`, however its size changes while it is read.
 */
export function readBounded(
  path: string,
  maxBytes: number,
  check?: (st: Stats) => string | undefined,
): { text: string } | BoundedFailure {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const errno = (e as NodeJS.ErrnoException).code ?? "unknown";
    if (errno === "ENOENT" || errno === "ENOTDIR") return { why: "missing" };
    if (errno === "ELOOP") return { why: "link" };
    return { why: "unreadable", errno };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { why: "not-regular" };
    const refusal = check?.(st);
    if (refusal !== undefined) return { why: "refused", refusal };
    if (st.size > maxBytes) return { why: "too-large" };
    const buf = Buffer.alloc(maxBytes + 1);
    let got = 0;
    for (;;) {
      const n = readSync(fd, buf, got, buf.length - got, null);
      if (n === 0) break;
      got += n;
      if (got > maxBytes) return { why: "too-large" };
    }
    return { text: buf.subarray(0, got).toString("utf8") };
  } catch (e) {
    return { why: "unreadable", errno: (e as NodeJS.ErrnoException).code ?? "unknown" };
  } finally {
    closeSync(fd);
  }
}
