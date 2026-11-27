import { dirname, isAbsolute, join } from "node:path";
import { FactoryError } from "../lib/errors.ts";
import { isWithin, realpathLoose, repoTooWide } from "../lib/paths.ts";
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

/** The variable that marks every process of a run, with the run's id, so `workerGone` finds one that left its group. */
export const RUN_MARKER = "FACTORY_RUN";

/**
 * The id the marker carries: the run's id qualified by its project, `<project>.<run-id>`
 * (`runMarker`). Run ids are numbered per factory, so `r0001` alone would be shared by every
 * factory's first run, and one runner would wait on, or kill, another factory's worker. It is one
 * word, so it matches as one.
 */
export const RUN_ID = /^[a-z0-9][a-z0-9-]{0,40}\.r\d{4,}$/;

/** The marker's value for run `runId` of `project`. Throws `bad-run-id` (exit 65) unless both are well formed. */
export function runMarker(project: string, runId: string): string {
  const id = `${project}.${runId}`;
  if (!RUN_ID.test(id)) throw new FactoryError("bad-run-id", `not a project and run id: ${id}`, 65);
  return id;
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

/**
 * What Claude Code loads from its config folder as instructions or settings (its user memory,
 * skills, agents, commands, rules, hooks, output styles, plugins and settings): in the workers'
 * folder these are write-denied, so a worker can't plant instructions for the workers after it.
 * Files, then folders, relative to the folder. The sandbox matches them in any case, as the file
 * system does.
 */
export const WORKER_INSTRUCTION_FILES: readonly string[] = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "settings.json",
  "settings.local.json",
];
export const WORKER_INSTRUCTION_FOLDERS: readonly string[] = [
  "skills",
  "agents",
  "commands",
  "rules",
  "hooks",
  "output-styles",
  "plugins",
];

/**
 * The one place under the denied folders that Claude Code writes itself during a run (verified
 * Q8): a built-in plugin's state, `plugins/store/`. Its other writes there (`.claude.json`,
 * `sessions/`, `session-env/`, `cache/`, `projects/`) are outside every denied name.
 */
export const WORKER_PLUGIN_STATE = "plugins/store";

/** Claude Code's cache folder. It holds a log folder per working folder, every session's (verified Q14). */
export function claudeCacheRoot(home: string): string {
  return join(home, "Library/Caches/claude-cli-nodejs");
}

/** Java's `String.hashCode` of `s`, over its UTF-16 code units: the hash in a long log folder's name. */
function javaHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return h;
}

/**
 * The worker's own log folder in `claudeCacheRoot`, by its exact name. Claude Code names it after
 * its working folder, the clone: every character outside `[a-zA-Z0-9]` becomes `-`, and a name
 * past 200 characters is cut there and given `-<hash>`, the absolute value of the working folder's
 * Java-style string hash in base 36. No environment variable moves the folder on macOS (from the
 * binary, verified Q14; the trial's Q11 re-run confirms it).
 */
export function claudeLogFolder(home: string, clone: string): string {
  const cwd = realpathLoose(clone);
  const name = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  const folder = name.length <= 200 ? name : `${name.slice(0, 200)}-${Math.abs(javaHash(cwd)).toString(36)}`;
  return join(claudeCacheRoot(realpathLoose(home)), folder);
}

/**
 * The worker's environment additions that go with the profile: the run's marker (`runId` is the
 * qualified id, `runMarker(project, id)`; anything else throws `bad-run-id`), `CI=true` (most test
 * runners then skip watch mode and prompts), every temp folder and cache in the run's own temp
 * folder (the profile allows no owner-wide one: npm's, yarn's, pip's, Go's and Gradle's), npm kept
 * off the owner's `~/.npmrc`, and git reading none of the owner's config (a run-local global file,
 * no system file), with no credential helper, no prompt, and the neutral worker identity.
 */
export function workerEnv(p: Pick<SandboxPaths, "runTmp">, runId: string): Record<string, string> {
  if (!RUN_ID.test(runId)) throw new FactoryError("bad-run-id", `not a project and run id: ${runId}`, 65);
  const tmp = realpathLoose(p.runTmp);
  return {
    [RUN_MARKER]: runId,
    CI: "true",
    TMPDIR: tmp,
    CLAUDE_CODE_TMPDIR: tmp,
    XDG_CACHE_HOME: join(tmp, "cache"),
    npm_config_cache: join(tmp, "npm-cache"),
    npm_config_userconfig: join(tmp, "npmrc"),
    YARN_CACHE_FOLDER: join(tmp, "yarn-cache"),
    PIP_CACHE_DIR: join(tmp, "pip-cache"),
    GOCACHE: join(tmp, "go-cache"),
    GOMODCACHE: join(tmp, "go-mod"),
    GRADLE_USER_HOME: join(tmp, "gradle"),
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
 * The worker's sandbox profile. It is only usable together with `workerEnv`: it denies the owner's
 * `~/.gitconfig` and `~/.config/git/config`, and git dies on a config file it can't read, so git
 * works only with `workerEnv`'s `GIT_CONFIG_GLOBAL`. A repo that is the home folder or above it, or
 * that is or holds the workspace or the factory's roots, is refused (`repo-too-wide`). In SBPL later
 * rules win, so the order is the point:
 * 1. Writes are denied, then allowed where a worker works. No owner-wide temp folder or cache is
 *    writable: `workerEnv` points them all into the run's temp folder.
 * 2. The owner's code root is read-denied, and so is each `sandbox.deny-read` entry that is the
 *    repo or a folder above it, so it denies the repo's neighbours but can't hide the repo.
 * 3. The product repo is read back, since the clone's alternates point into it.
 * 4. The owner's and the factory's private places are denied outright, and the other
 *    `sandbox.deny-read` entries, so they stay denied even inside the repo.
 * 5. The worker's own folders are allowed back. The folders above them and above the repo may be
 *    stat'd, not listed or read: git, Node's realpath and `cd` stat each of them.
 * 6. The instruction files of the workers' Claude folder (`WORKER_INSTRUCTION_FILES` and
 *    `_FOLDERS`) are made read-only, and so is the folder itself, so it can't be moved aside and
 *    replaced; Claude Code's own `plugins/store` is allowed back.
 * 7. The product repo is made read-only.
 * 8. Credential programs, background jobs, opening apps and Apple events are denied, and so is a
 *    signal to any process outside the worker's own sandbox.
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
  const home = (rel: string): string => join(p.home, rel);
  const tooWide = repoTooWide(p.repo, p);
  if (tooWide) throw new FactoryError("repo-too-wide", `the product repo can't be ${p.repo}: ${tooWide}`, 65);
  const aboveRepo = p.extraDenyRead.filter((dir) => isAbsolute(dir) && isWithin(p.repo, dir));
  const otherDenyRead = p.extraDenyRead.filter((dir) => !aboveRepo.includes(dir));
  const log = claudeLogFolder(p.home, p.clone);
  // `~/.claude.json` and its siblings (`.backup`, `.lock`, …) by the realpathed home's name, and a
  // symlinked file's target too, since the sandbox matches the path a link resolves to.
  const claudeJson = join(realpathLoose(p.home), ".claude.json");
  const claudeJsonTarget = realpathLoose(claudeJson);
  const above = new Set<string>();
  for (const dir of [p.clone, p.runTmp, p.workerClaudeDir, p.repo, log]) {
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
    rule("deny file-read*", [subpath(p.codeRoot), ...aboveRepo.map(subpath)]),
    `(allow file-read* ${subpath(p.repo)})`,
    rule("deny file-read* file-write*", [
      subpath(p.workspace),
      subpath(p.factoriesRoot),
      subpath(p.worktreesRoot),
      subpath(home(".claude")),
      `(prefix ${sbplString(claudeJson)})`,
      ...(claudeJsonTarget === claudeJson ? [] : [literal(claudeJsonTarget)]),
      subpath(home(".config/software-factory")),
      subpath(p.pluginRoot),
      ...otherDenyRead.map(subpath),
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
      subpath(log),
    ]),
    rule("deny file-write*", [
      literal(p.workerClaudeDir),
      ...WORKER_INSTRUCTION_FILES.map((name) => literal(join(p.workerClaudeDir, name))),
      ...WORKER_INSTRUCTION_FOLDERS.map((name) => subpath(join(p.workerClaudeDir, name))),
    ]),
    `(allow file-write* ${subpath(join(p.workerClaudeDir, WORKER_PLUGIN_STATE))})`,
    rule("allow file-read-metadata", [...above].map(literal)),
    `(deny file-write* ${subpath(p.repo)})`,
    // The sandbox matches an exec by its real path, so these catch a program reached through a
    // symlink of another name too, and by name wherever it is. Literal denies of the git-core
    // helpers would add nothing, and would deny git itself: most of them (store, cache) are
    // symlinks to the git binary. `gh` hands out its Keychain token (`gh auth token`). A copy under
    // another name still runs: denying exec from every folder a worker can write is ruled out, since
    // builders run their own tests and programs, and that token stays design §15.7's accepted risk.
    rule("deny process-exec", [
      `(regex #"/git-credential-[^/]*$")`,
      `(regex #"/docker-credential-[^/]*$")`,
      `(regex #"/gh$")`,
    ]),
    // A worker may signal only its own processes: never the coordinator, the runner, another
    // run's worker or another of the owner's programs.
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny job-creation)",
    "(deny lsopen)",
    "(deny appleevent-send)",
    "",
  ].join("\n");
}
