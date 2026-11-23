import { dirname, isAbsolute, join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { realpathLoose } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";

/** Everything a worker's sandbox profile names. Paths are absolute; the profile realpaths them. */
export interface SandboxPaths extends Pick<
  Layout,
  "home" | "pluginRoot" | "workerClaudeDir" | "factoriesRoot" | "worktreesRoot"
> {
  clone: string;
  runTmp: string;
  repo: string;
  workspace: string;
  /** `sandbox.writable` */
  extraWritable: string[];
  /** `sandbox.deny-read` */
  extraDenyRead: string[];
}

/** `s` as an SBPL string literal, with `\` and `"` escaped. */
export function sbplString(s: string): string {
  return `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/**
 * What Claude Code itself writes outside its config folder (verified Q11): the login Keychain,
 * its caches, and the lock that marks its version as in use (the one denial Q11 observed). Never
 * the binary's own folder, `~/.local/share/claude/versions/`, which stays read-only.
 */
export function claudeWritable(home: string): string[] {
  return [join(home, "Library/Keychains"), join(home, "Library/Caches"), join(home, ".local/state/claude/locks")];
}

/**
 * The worker's sandbox profile. In SBPL later rules win, so the order is the point: writes are
 * denied, then allowed where a worker works; the owner's and the factory's private places are
 * denied outright; the worker's own folders are allowed back, and the folders above them may be
 * stat'd (not listed or read); the product repo is made read-only. Verified Q11 ran this order as
 * test/fixtures/draft.sb, but with a clone outside every denied folder: under the real layout,
 * git, Node's realpath and `cd` stat each folder above the clone and the workers' config folder,
 * and fail when those stats are denied (test/sandbox.test.ts).
 */
export function sandboxProfile(p: SandboxPaths): string {
  const real = (path: string): string => {
    if (!isAbsolute(path)) throw new FactoryError("sandbox-path", `sandbox path is not absolute: ${path}`, 65);
    return sbplString(realpathLoose(path));
  };
  const subpath = (path: string): string => `(subpath ${real(path)})`;
  const literal = (path: string): string => `(literal ${real(path)})`;
  const home = (rel: string): string => join(p.home, rel);
  const above = new Set<string>();
  for (const dir of [p.clone, p.runTmp, p.workerClaudeDir]) {
    for (let d = dirname(realpathLoose(dir)); d !== dirname(d); d = dirname(d)) above.add(d);
  }
  const rule = (head: string, items: string[]): string => `(${head}\n${items.map((i) => `  ${i}`).join("\n")})`;

  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    rule("allow file-write*", [
      subpath(p.clone),
      subpath(p.runTmp),
      subpath(p.workerClaudeDir),
      subpath("/private/tmp"),
      subpath("/private/var/folders"),
      subpath(home(".npm")),
      subpath(home(".cache")),
      ...claudeWritable(p.home).map(subpath),
      ...p.extraWritable.map(subpath),
      literal("/dev/null"),
      literal("/dev/zero"),
      literal("/dev/dtracehelper"),
      `(regex #"^/dev/tty")`,
      `(regex #"^/dev/fd/")`,
      literal("/dev/ptmx"),
    ]),
    rule("deny file-read* file-write*", [
      subpath(p.workspace),
      subpath(p.factoriesRoot),
      subpath(p.worktreesRoot),
      subpath(home(".claude")),
      literal(home(".claude.json")),
      literal(home(".claude.json.backup")),
      subpath(home(".config/software-factory")),
      subpath(p.pluginRoot),
      ...p.extraDenyRead.map(subpath),
      subpath(home(".ssh")),
      literal(home(".git-credentials")),
      subpath(home(".config/git/credentials")),
      subpath(home(".config/gh")),
      literal(home(".netrc")),
    ]),
    rule("allow file-read* file-write*", [subpath(p.clone), subpath(p.runTmp), subpath(p.workerClaudeDir)]),
    rule("allow file-read-metadata", [...above].map(literal)),
    `(deny file-write* ${subpath(p.repo)})`,
    `(deny process-exec (regex #"/git-credential-[^/]*$"))`,
    "",
  ].join("\n");
}
