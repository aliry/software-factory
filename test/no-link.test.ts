import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FactoryError } from "../src/lib/errors.ts";
import { checkDir, readNoFollow, readRegular } from "../src/lib/no-link.ts";
import { tempDir } from "./helpers/tmp.ts";

const CODES = ["memory-unreadable", "waiver-unreadable", "record-unreadable", "gate-unconfirmed"];

function refused(fn: () => unknown, code: string): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code);
    assert.equal(e.exitCode, 65);
    return true;
  });
}

function mkfifo(path: string): void {
  const r = spawnSync("mkfifo", [path]);
  assert.equal(r.status, 0, String(r.stderr));
}

test("readRegular reads a regular file, and returns undefined when it or a folder on the way is absent", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "a/b"), { recursive: true });
  writeFileSync(join(root, "a/b/f.md"), "text\n");
  assert.equal(readRegular(join(root, "a/b/f.md"), root, "memory-unreadable"), "text\n");
  assert.equal(readRegular(join(root, "a/b/none.md"), root, "memory-unreadable"), undefined);
  assert.equal(readRegular(join(root, "a/none/f.md"), root, "memory-unreadable"), undefined);
});

test("readRegular refuses a link, a folder, a pipe, and a file under a folder that is a link, with the code given", (t) => {
  for (const code of CODES) {
    const root = tempDir(t);
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real/f.md"), "forged\n");
    mkdirSync(join(root, "d"));
    symlinkSync(join(root, "real/f.md"), join(root, "d/link.md"));
    mkdirSync(join(root, "d/folder.md"));
    mkfifo(join(root, "d/pipe.md"));
    symlinkSync(join(root, "real"), join(root, "linked"));
    refused(() => readRegular(join(root, "d/link.md"), root, code), code);
    refused(() => readRegular(join(root, "d/folder.md"), root, code), code);
    refused(() => readRegular(join(root, "d/pipe.md"), root, code), code);
    refused(() => readRegular(join(root, "linked/f.md"), root, code), code);
    // A file where a folder goes on the way down.
    writeFileSync(join(root, "plain"), "");
    refused(() => readRegular(join(root, "plain/f.md"), root, code), code);
  }
});

test("readRegular refuses a root that is itself a link", (t) => {
  const base = tempDir(t);
  mkdirSync(join(base, "real"));
  writeFileSync(join(base, "real/f.md"), "x");
  symlinkSync(join(base, "real"), join(base, "root"));
  refused(() => readRegular(join(base, "root/f.md"), join(base, "root"), "waiver-unreadable"), "waiver-unreadable");
});

test("checkDir: true for a folder, false when absent, and refuses a link, a file or a pipe where a folder goes", (t) => {
  for (const code of CODES) {
    const root = tempDir(t);
    mkdirSync(join(root, "a/b"), { recursive: true });
    assert.equal(checkDir(join(root, "a/b"), root, code), true);
    assert.equal(checkDir(root, root, code), true);
    assert.equal(checkDir(join(root, "a/none"), root, code), false);
    assert.equal(checkDir(join(root, "none/deeper"), root, code), false);
    symlinkSync(join(root, "a/b"), join(root, "link"));
    refused(() => checkDir(join(root, "link"), root, code), code);
    refused(() => checkDir(join(root, "link/c"), root, code), code);
    writeFileSync(join(root, "file"), "");
    refused(() => checkDir(join(root, "file"), root, code), code);
    mkfifo(join(root, "pipe"));
    refused(() => checkDir(join(root, "pipe"), root, code), code);
  }
});

test("checkDir refuses a root that is itself a link", (t) => {
  const base = tempDir(t);
  mkdirSync(join(base, "real/sub"), { recursive: true });
  symlinkSync(join(base, "real"), join(base, "root"));
  refused(() => checkDir(join(base, "root/sub"), join(base, "root"), "gate-unconfirmed"), "gate-unconfirmed");
  refused(() => checkDir(join(base, "root"), join(base, "root"), "gate-unconfirmed"), "gate-unconfirmed");
});

test("readRegular refuses a file with a second name (a hard link), wherever the other name is", (t) => {
  for (const code of CODES) {
    const base = tempDir(t);
    const root = join(base, "root");
    mkdirSync(join(root, "d"), { recursive: true });
    writeFileSync(join(root, "d/f.md"), "record\n");
    linkSync(join(root, "d/f.md"), join(base, "outside.md"));
    refused(() => readRegular(join(root, "d/f.md"), root, code), code);
  }
});

// The open and its re-check, each check pinned on its own: readRegular's lstats would catch each of
// these first.
test("readNoFollow reads a regular file with one name, and returns undefined when it is absent", (t) => {
  const root = tempDir(t);
  writeFileSync(join(root, "f.md"), "text\n");
  assert.equal(readNoFollow(join(root, "f.md"), "memory-unreadable"), "text\n");
  assert.equal(readNoFollow(join(root, "none.md"), "memory-unreadable"), undefined);
});

test("readNoFollow refuses a link, never reading its target", (t) => {
  for (const code of CODES) {
    const root = tempDir(t);
    writeFileSync(join(root, "real.md"), "forged\n");
    symlinkSync(join(root, "real.md"), join(root, "link.md"));
    refused(() => readNoFollow(join(root, "link.md"), code), code);
  }
});

test("readNoFollow refuses a pipe, without waiting on a writer", (t) => {
  for (const code of CODES) {
    const root = tempDir(t);
    mkfifo(join(root, "pipe.md"));
    refused(() => readNoFollow(join(root, "pipe.md"), code), code);
  }
});

test("readNoFollow refuses a folder", (t) => {
  for (const code of CODES) {
    const root = tempDir(t);
    mkdirSync(join(root, "folder.md"));
    refused(() => readNoFollow(join(root, "folder.md"), code), code);
  }
});

test("readNoFollow refuses a file with a second name standing", (t) => {
  for (const code of CODES) {
    const root = tempDir(t);
    writeFileSync(join(root, "f.md"), "record\n");
    linkSync(join(root, "f.md"), join(root, "other.md"));
    refused(() => readNoFollow(join(root, "f.md"), code), code);
  }
});
