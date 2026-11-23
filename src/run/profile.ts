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
  /** `sandbox.code-root`: where the owner keeps their repos, read-denied except for `repo`. */
  codeRoot: string;
  /** `sandbox.writable` */
  extraWritable: string[];
  /** `sandbox.deny-read` */
  extraDenyRead: string[];
}

/** The neutral identity on every worker commit. */
export const WORKER_IDENTITY = { name: "factory worker", email: "worker@factory.invalid" };

/** `s` as an SBPL string literal, with `\` and `"` escaped. */
export function sbplString(s: string): string {
  return `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/**
 * What Claude Code itself writes outside its config folder, its temp folder and its log folder:
 * the login Keychain (it refreshes its token there with `security add-generic-password -U`) and
 * the version locks (the one denial verified Q11 observed). Never the binary's own folder,
 * `~/.local/share/claude/versions/`, which stays read-only.
 */
export function claudeWritable(home: string): string[] {
  return [join(home, "Library/Keychains"), join(home, ".local/state/claude/locks")];
}

/** Claude Code's cache folder. It holds a log folder per working folder, every session's (verified Q14). */
export function claudeCacheRoot(home: string): string {
  return join(home, "Library/Caches/claude-cli-nodejs");
}

/**
 * The worker's own log folder in `claudeCacheRoot`. Claude Code names it after its working folder,
 * the clone: every character outside `[a-zA-Z0-9]` becomes `-`, and a name past 200 characters is
 * cut there and given `-<hash>`, which a prefix covers (from the binary, verified Q14; the trial's
 * Q11 re-run confirms it).
 */
function claudeLogFolder(home: string, clone: string): { filter: "subpath" | "prefix"; path: string } {
  const name = realpathLoose(clone).replace(/[^a-zA-Z0-9]/g, "-");
  if (name.length <= 200) return { filter: "subpath", path: join(claudeCacheRoot(realpathLoose(home)), name) };
  return { filter: "prefix", path: `${join(claudeCacheRoot(realpathLoose(home)), name.slice(0, 200))}-` };
}

/**
 * The worker's environment additions that go with the profile: every temp folder and cache in
 * the run's own temp folder (the profile allows no owner-wide one), npm kept off the owner's
 * `~/.npmrc`, and git reading none of the owner's config (a run-local global file, no system
 * file), with no credential helper, no prompt, and the neutral worker identity.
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
    GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: WORKER_IDENTITY.name,
    GIT_AUTHOR_EMAIL: WORKER_IDENTITY.email,
    GIT_COMMITTER_NAME: WORKER_IDENTITY.name,
    GIT_COMMITTER_EMAIL: WORKER_IDENTITY.email,
  };
}

/**
 * The worker's sandbox profile. In SBPL later rules win, so the order is the point:
 * 1. Writes are denied, then allowed where a worker works. No owner-wide temp folder or cache is
 *    writable: `workerEnv` points them all into the run's temp folder.
 * 2. The owner's code root is read-denied, and the product repo read back, since the clone's
 *    alternates point into it.
 * 3. The owner's and the factory's private places are denied outright, so they stay denied even
 *    inside the repo.
 * 4. The worker's own folders are allowed back. The folders above them and above the repo may be
 *    stat'd, not listed or read: git, Node's realpath and `cd` stat each of them.
 * 5. The product repo is made read-only.
 * 6. Credential programs, background jobs, opening apps and Apple events are denied.
 * test/fixtures/draft.sb, the hand-written draft verified Q11 ran, predates most of this. This
 * function is the source, and the trial re-runs Q11 against it.
 */
export function sandboxProfile(p: SandboxPaths): string {
  const real = (path: string): string => {
    if (!isAbsolute(path)) throw new FactoryError("sandbox-path", `sandbox path is not absolute: ${path}`, 65);
    return sbplString(realpathLoose(path));
  };
  const subpath = (path: string): string => `(subpath ${real(path)})`;
  const literal = (path: string): string => `(literal ${real(path)})`;
  const prefix = (path: string): string => `(prefix ${real(path)})`;
  const home = (rel: string): string => join(p.home, rel);
  const log = claudeLogFolder(p.home, p.clone);
  const above = new Set<string>();
  for (const dir of [p.clone, p.runTmp, p.workerClaudeDir, p.repo, log.path]) {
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
    `(deny file-read* ${subpath(p.codeRoot)})`,
    `(allow file-read* ${subpath(p.repo)})`,
    rule("deny file-read* file-write*", [
      subpath(p.workspace),
      subpath(p.factoriesRoot),
      subpath(p.worktreesRoot),
      subpath(home(".claude")),
      prefix(home(".claude.json")),
      subpath(home(".config/software-factory")),
      subpath(p.pluginRoot),
      ...p.extraDenyRead.map(subpath),
      subpath(home(".ssh")),
      literal(home(".git-credentials")),
      subpath(home(".config/git/credentials")),
      literal(home(".gitconfig")),
      literal(home(".config/git/config")),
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
      subpath(home("Library/Application Support/Claude")),
      literal(home(".zsh_history")),
      literal(home(".bash_history")),
      subpath(home(".zsh_sessions")),
      subpath(claudeCacheRoot(p.home)),
    ]),
    rule("allow file-read* file-write*", [
      subpath(p.clone),
      subpath(p.runTmp),
      subpath(p.workerClaudeDir),
      log.filter === "subpath" ? subpath(log.path) : prefix(log.path),
    ]),
    rule("allow file-read-metadata", [...above].map(literal)),
    `(deny file-write* ${subpath(p.repo)})`,
    // The sandbox matches an exec by its real path, so these catch a program reached through a
    // symlink of another name too. Literal denies of the git-core helpers would add nothing, and
    // would deny git itself: most of them (store, cache) are symlinks to the git binary. `gh`
    // hands out its Keychain token (`gh auth token`), so it is denied where it gets installed.
    rule("deny process-exec", [
      `(regex #"/git-credential-[^/]*$")`,
      `(regex #"/docker-credential-[^/]*$")`,
      `(regex #"^/(opt/homebrew|usr/local|opt/local)/(.*/)?gh$")`,
    ]),
    "(deny job-creation)",
    "(deny lsopen)",
    "(deny appleevent-send)",
    "",
  ].join("\n");
}
