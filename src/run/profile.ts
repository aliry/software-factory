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
 * What Claude Code itself writes outside its config folder and its temp folder: the login
 * Keychain (it refreshes its token there with `security add-generic-password -U`), its own cache
 * folder (`~/Library/Caches/claude-cli-nodejs`, from the binary), and the version locks (the one
 * denial verified Q11 observed). Never the binary's own folder, `~/.local/share/claude/versions/`,
 * which stays read-only.
 */
export function claudeWritable(home: string): string[] {
  return [
    join(home, "Library/Keychains"),
    join(home, "Library/Caches/claude-cli-nodejs"),
    join(home, ".local/state/claude/locks"),
  ];
}

/**
 * The worker's environment additions that go with the profile: every temp folder and cache in
 * the run's own temp folder (the profile allows no owner-wide one), npm kept off the owner's
 * `~/.npmrc`, and git with no credential helper and no prompt.
 */
export function workerEnv(p: Pick<SandboxPaths, "runTmp">): Record<string, string> {
  const tmp = realpathLoose(p.runTmp);
  return {
    TMPDIR: tmp,
    CLAUDE_CODE_TMPDIR: tmp,
    XDG_CACHE_HOME: join(tmp, "cache"),
    npm_config_cache: join(tmp, "npm-cache"),
    npm_config_userconfig: join(tmp, "npmrc"),
    YARN_CACHE_FOLDER: join(tmp, "yarn-cache"),
    PIP_CACHE_DIR: join(tmp, "pip-cache"),
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_TERMINAL_PROMPT: "0",
  };
}

/**
 * The worker's sandbox profile. In SBPL later rules win, so the order is the point: writes are
 * denied, then allowed where a worker works; the owner's and the factory's private places are
 * denied outright; the worker's own folders are allowed back, and the folders above them may be
 * stat'd (not listed or read); the product repo is made read-only. No owner-wide temp folder
 * or cache is writable: `workerEnv` points them all into the run's temp folder. Verified Q11 ran this order as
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
      ...claudeWritable(p.home).map(subpath),
      ...p.extraWritable.map(subpath),
      literal("/dev/null"),
      literal("/dev/zero"),
      literal("/dev/dtracehelper"),
      literal("/dev/tty"),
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
      subpath(home(".aws")),
      subpath(home(".config/gcloud")),
      subpath(home(".azure")),
      subpath(home(".kube")),
      literal(home(".docker/config.json")),
      literal(home(".npmrc")),
      literal(home(".pypirc")),
      subpath(home(".config/hub")),
      subpath(home(".gnupg")),
      subpath(home("Library/Application Support/Code/User/globalStorage")),
    ]),
    rule("allow file-read* file-write*", [subpath(p.clone), subpath(p.runTmp), subpath(p.workerClaudeDir)]),
    rule("allow file-read-metadata", [...above].map(literal)),
    `(deny file-write* ${subpath(p.repo)})`,
    // The sandbox matches an exec by its real path, so this catches a helper reached through a
    // symlink of another name too. Literal denies of the git-core helpers would add nothing, and
    // would deny git itself: most of them (store, cache) are symlinks to the git binary.
    `(deny process-exec (regex #"/git-credential-[^/]*$"))`,
    "",
  ].join("\n");
}
