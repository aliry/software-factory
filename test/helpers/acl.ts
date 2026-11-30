import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { toolHook } from "../../src/run/clone.ts";

const TOOLS = { env: { PATH: "/usr/bin:/bin" } };

/** Adds the ACL entry `entry` (`chmod +a`) to `path` itself; throws when it can't. */
export function addAcl(path: string, entry: string): void {
  const r = spawnSync("/bin/chmod", ["-h", "+a", entry, path], { ...TOOLS, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`chmod +a ${entry} ${path}: ${r.stderr}`);
}

/** The ACL entries of `path` itself (`ls -led`), one per line, or "" when it has none. */
export function aclOf(path: string): string {
  const r = spawnSync("/bin/ls", ["-led", path], { ...TOOLS, encoding: "utf8" });
  return r.stdout.split("\n").slice(1).join("\n").trim();
}

/**
 * Clears every user flag and ACL under `dir` and makes its folders 0700 and its entries readable
 * and writable by their owner, never following a link (`find -P`, `chmod -h`, `chflags -R`); a
 * few times over, for what a folder that could not be read hid. Nothing there is fine.
 */
export function unlockTree(dir: string): void {
  if (!existsSync(dir)) return;
  for (let i = 0; i < 4; i++) {
    spawnSync("/usr/bin/chflags", ["-R", "nouchg,nouappnd", dir], TOOLS);
    // A link's own ACL too: `chmod -h` acts on the link, never on its target.
    spawnSync("/usr/bin/find", ["-P", dir, "-exec", "/bin/chmod", "-h", "-N", "{}", "+"], TOOLS);
    // `chmod -h -N` opens a folder, which `deny list` refuses; the path form doesn't (-type d never selects a link).
    spawnSync("/usr/bin/find", ["-P", dir, "-type", "d", "-exec", "/bin/chmod", "-N", "{}", "+"], TOOLS);
    spawnSync("/usr/bin/find", ["-P", dir, "-type", "d", "-exec", "/bin/chmod", "-h", "700", "{}", "+"], TOOLS);
    spawnSync("/usr/bin/find", ["-P", dir, "!", "-type", "l", "-exec", "/bin/chmod", "-h", "u+rw", "{}", "+"], TOOLS);
  }
}

/** A canary outside the tree under test: a folder and two files in it, with ACL entries, modes and the immutable flag. */
export interface Canary {
  dir: string;
  file: string;
  flagged: string;
  /** Asserts nothing of the canary changed (its ACLs, modes, flags and the file's bytes). */
  intact: () => string[];
}

/**
 * A canary folder of its own temp folder, `deny delete_child` and mode 0555, holding the file `c`
 * (`deny delete`, mode 0400) and the file `u` (flagged `uchg`; a flag would stop `chmod -N`). One
 * hook, registered before anything is made, unlocks it, checks nothing is left locked (throwing
 * if something is) and removes its temp folder.
 */
export function aclCanary(t: TestContext): Canary {
  let top = "";
  t.after(() => {
    if (top === "") return;
    const dir = join(top, "canary");
    if (existsSync(dir)) {
      spawnSync("/usr/bin/chflags", ["-h", "nouchg", join(dir, "u")], TOOLS);
      for (const path of [dir, join(dir, "c"), join(dir, "u")]) spawnSync("/bin/chmod", ["-h", "-N", path], TOOLS);
      spawnSync("/bin/chmod", ["-h", "700", dir], TOOLS);
      const left = spawnSync("/bin/ls", ["-ledO", dir, join(dir, "c"), join(dir, "u")], { ...TOOLS, encoding: "utf8" }).stdout;
      if (/^ \d+: |uchg/m.test(left)) throw new Error(`the canary is still locked:\n${left}`);
    }
    rmSync(top, { recursive: true, force: true });
  });
  top = realpathSync(mkdtempSync(join(tmpdir(), "sf-test-")));
  const dir = join(top, "canary");
  mkdirSync(dir);
  const file = join(dir, "c");
  const flagged = join(dir, "u");
  writeFileSync(file, "canary\n");
  writeFileSync(flagged, "canary\n");
  addAcl(dir, "everyone deny delete_child");
  addAcl(file, "everyone deny delete");
  spawnSync("/bin/chmod", ["400", file], TOOLS);
  spawnSync("/usr/bin/chflags", ["uchg", flagged], TOOLS);
  spawnSync("/bin/chmod", ["555", dir], TOOLS);
  const look = (): string => spawnSync("/bin/ls", ["-ledO", dir, file, flagged], { ...TOOLS, encoding: "utf8" }).stdout;
  const before = look();
  return {
    dir,
    file,
    flagged,
    intact: () => {
      const now = look();
      return now === before ? [] : [`before:\n${before}\nafter:\n${now}`];
    },
  };
}

/**
 * A folder `name` in `parent` holding `in`, a folder `rmSync` can't remove in one go (`deny
 * delete_child`), which holds a link to the canary folder (`link`) and one to each of its files
 * (`flink`, `ulink`).
 */
export function linkTrap(parent: string, name: string, canary: Canary): void {
  const d = join(parent, name, "in");
  mkdirSync(d, { recursive: true });
  symlinkSync(canary.dir, join(d, "link"));
  symlinkSync(canary.file, join(d, "flink"));
  symlinkSync(canary.flagged, join(d, "ulink"));
  addAcl(d, "everyone deny delete_child");
}

/**
 * Sets the runner's `toolHook` so that, right before the `k`th tool command (from 0) that names
 * `target` or a path under it, the entry there is moved to `<target>-real` (its `uchg` flag
 * cleared first) and a link to the canary folder put in its place: what a process of the worker's
 * that outlived the reap can do at any instant. Returns each such command, as one line. A hook
 * registered on `t` unsets it.
 */
export function swapForLink(t: TestContext, target: string, canary: Canary, k: number): string[] {
  t.after(() => {
    toolHook.before = undefined;
  });
  const named: string[] = [];
  toolHook.before = (cmd, args) => {
    if (!args.some((a) => a === target || a.startsWith(`${target}/`))) return undefined;
    if (named.length === k) {
      spawnSync("/usr/bin/chflags", ["-h", "nouchg", target], TOOLS);
      renameSync(target, `${target}-real`);
      symlinkSync(canary.dir, target);
    }
    named.push([cmd, ...args].join(" "));
    return undefined;
  };
  return named;
}

/**
 * Sets the runner's `toolHook` so that no command clears an ACL, as for one no stock tool clears
 * (`deny read,delete` on a link of the worker's): `chmod -N` fails on an entry that has one, and
 * `find ... chmod -N` does nothing. A hook registered on `t` unsets it.
 */
export function noAclClears(t: TestContext): void {
  t.after(() => {
    toolHook.before = undefined;
  });
  toolHook.before = (cmd, args) => {
    if (!args.includes("-N")) return undefined;
    if (cmd === "/usr/bin/find") return ["/usr/bin/true", []];
    return aclOf(args[args.length - 1] ?? "") === "" ? undefined : ["/usr/bin/false", []];
  };
}
