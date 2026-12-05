import { basename, dirname, isAbsolute, join } from "node:path";
import type { EngineSandbox } from "../engines/engine.ts";
import { FactoryError } from "../lib/errors.ts";
import { isWithin, realpathLoose, repoTooWide } from "../lib/paths.ts";
import type { Layout } from "../lib/paths.ts";

/** Everything a worker's sandbox profile names. Paths are absolute; the profile realpaths them. */
export interface SandboxPaths extends Pick<Layout, "home" | "pluginRoot" | "factoriesRoot" | "worktreesRoot"> {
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

/** What a worker's engine adds to the profile every worker gets (`profileRules`). */
export interface ProfileRules {
  /** The run's engine's own allowances. */
  sandbox: EngineSandbox;
  /** Every engine's private places of the owner's; a trailing `*` names a prefix. */
  ownerPrivate: readonly string[];
  /** Patterns of every other engine's programs, exec-denied. */
  execDenied: readonly string[];
}

/** The variable that marks every process of a run, with the run's id, so `workerGone` finds one that left its group. */
export const RUN_MARKER = "FACTORY_RUN";

/**
 * The id the marker carries: the run's id qualified by its project, `<project>.<run-id>`
 * (`runMarker`). Run ids are numbered per factory, so `r0001` alone would be shared by every
 * factory's first run, and one runner would wait on, or kill, another factory's worker. It is one
 * word, so it matches as one. A reading run's (spec 5.6.7) is `<project>.reading-<pid>`, outside
 * the run ids' form, so no run's marker is ever its.
 */
export const RUN_ID = /^[a-z0-9][a-z0-9-]{0,40}\.(?:r\d{4,}|reading-\d{1,10})$/;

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

/** Which of the places every worker is denied a `NeutralDeny` belongs to. */
export type NeutralGroup = "workspace" | "factories" | "worktrees" | "factory-config" | "plugin" | "code-root" | "credentials";

/** A place every worker is denied, whatever its engine: a folder, or one file (`literal`). */
export interface NeutralDeny {
  group: NeutralGroup;
  path: string;
  literal: boolean;
}

/**
 * The places every worker's profile denies, whatever its engine, in the profile's order: the
 * workspace (when given), the factories and worktrees folders, the factory's config folder, the
 * plugin, the owner's code root (when given; the profile denies it for reads only, before the repo
 * is read back), and the owner's credentials and histories. `profileRules` refuses an engine
 * allowance that would undo one.
 */
export function neutralDenies(
  p: Pick<Layout, "home" | "pluginRoot" | "factoriesRoot" | "worktreesRoot"> & { workspace?: string; codeRoot?: string },
): NeutralDeny[] {
  const folder = (group: NeutralGroup, path: string): NeutralDeny => ({ group, path, literal: false });
  const home = (rel: string, literal = false): NeutralDeny => ({ group: "credentials", path: join(p.home, rel), literal });
  return [
    ...(p.workspace !== undefined ? [folder("workspace", p.workspace)] : []),
    folder("factories", p.factoriesRoot),
    folder("worktrees", p.worktreesRoot),
    folder("factory-config", join(p.home, ".config/software-factory")),
    folder("plugin", p.pluginRoot),
    ...(p.codeRoot !== undefined ? [folder("code-root", p.codeRoot)] : []),
    home(".ssh"),
    home(".git-credentials", true),
    home(".config/git/credentials"),
    home(".gitconfig", true),
    home(".config/git/config", true),
    home(".config/gh"),
    home(".netrc", true),
    home(".aws"),
    home(".config/gcloud"),
    home(".azure"),
    home(".kube"),
    home(".docker/config.json", true),
    home(".npmrc", true),
    home(".pypirc", true),
    home(".config/hub"),
    home(".gnupg"),
    home("Library/Application Support/Code/User/globalStorage"),
    home("Library/Application Support/Claude"),
    home(".zsh_history", true),
    home(".bash_history", true),
    home(".zsh_sessions"),
  ];
}

/**
 * The worker's sandbox profile: the rules every worker gets, composed with its engine's (`rules`).
 * It is only usable together with `workerEnv`: it denies the owner's `~/.gitconfig` and
 * `~/.config/git/config`, and git dies on a config file it can't read, so git works only with
 * `workerEnv`'s `GIT_CONFIG_GLOBAL`. A repo that is the home folder or above it, or that is or holds
 * the workspace or the factory's roots, is refused (`repo-too-wide`). In SBPL later rules win, so
 * the order is the point:
 * 1. Writes are denied, then allowed where a worker works, and where its engine writes
 *    (`sandbox.writable`). No owner-wide temp folder or cache is writable: `workerEnv` points them
 *    all into the run's temp folder.
 * 2. The owner's code root is read-denied, and so is each `sandbox.deny-read` entry that is the
 *    repo or a folder above it, so it denies the repo's neighbours but can't hide the repo.
 * 3. The product repo is read back, since the clone's alternates point into it.
 * 4. The owner's and the factory's private places are denied outright, and the other
 *    `sandbox.deny-read` entries, so they stay denied even inside the repo; then every engine's
 *    private places (`ownerPrivate`) and the engine's `denied`.
 * 5. The worker's own folders are allowed back, and the engine's (`allowBack`). The folders above
 *    them and above the repo may be stat'd, not listed or read: git, Node's realpath and `cd` stat
 *    each of them.
 * 6. The engine's instruction files and folders (`readOnly`) are made read-only, and what it
 *    writes among them itself (`readOnly.except`) is allowed back.
 * 7. The product repo is made read-only.
 * 8. Credential programs, every other engine's programs (`execDenied`), background jobs, opening
 *    apps and Apple events are denied, and so is a signal to any process outside the worker's own
 *    sandbox.
 * With `cloneWritable: false` (the login step's profile), the clone is made read-only after 6.
 * test/fixtures/draft.sb, the hand-written draft verified Q11 ran, predates most of this. This
 * function is the source, and the trial re-runs Q11 against it.
 */
export function sandboxProfile(p: SandboxPaths, rules: ProfileRules, o: { cloneWritable?: boolean } = {}): string {
  const absolute = (path: string): string => {
    if (!isAbsolute(path)) throw new FactoryError("sandbox-path", `sandbox path is not absolute: ${path}`, 65);
    return path;
  };
  const real = (path: string): string => sbplString(realpathLoose(absolute(path)));
  const subpath = (path: string): string => `(subpath ${real(path)})`;
  const literal = (path: string): string => `(literal ${real(path)})`;
  const tooWide = repoTooWide(p.repo, p);
  if (tooWide) throw new FactoryError("repo-too-wide", `the product repo can't be ${p.repo}: ${tooWide}`, 65);
  const aboveRepo = p.extraDenyRead.filter((dir) => isAbsolute(dir) && isWithin(p.repo, dir));
  const otherDenyRead = p.extraDenyRead.filter((dir) => !aboveRepo.includes(dir));
  // A prefix entry (`~/.claude.json*`: the file and its siblings `.backup`, `.lock`, …) by its
  // realpathed folder's name, and a symlinked file's target too, since the sandbox matches the path
  // a link resolves to. Anything else is a folder.
  const ownerPrivate = (entry: string): string[] => {
    if (!entry.endsWith("*")) return [subpath(entry)];
    const named = absolute(entry.slice(0, -1));
    const file = join(realpathLoose(dirname(named)), basename(named));
    const target = realpathLoose(file);
    return [`(prefix ${sbplString(file)})`, ...(target === file ? [] : [literal(target)])];
  };
  const neutral = neutralDenies(p);
  const ofGroups = (groups: NeutralGroup[]): string[] =>
    neutral.filter((d) => groups.includes(d.group)).map((d) => (d.literal ? literal(d.path) : subpath(d.path)));
  const { sandbox } = rules;
  const above = new Set<string>();
  for (const dir of [p.clone, p.runTmp, p.repo, ...sandbox.allowBack]) {
    for (let d = dirname(realpathLoose(dir)); d !== dirname(d); d = dirname(d)) above.add(d);
  }
  const rule = (head: string, items: string[]): string => `(${head}\n${items.map((i) => `  ${i}`).join("\n")})`;
  const readOnly = [...sandbox.readOnly.literals.map(literal), ...sandbox.readOnly.subpaths.map(subpath)];
  // `#"…"` takes its text raw: a `"` ends it early and a trailing unpaired `\` leaves a dangling
  // escape, and sandbox-exec refuses either (exit 65); a line break would start a new rule. Such a
  // pattern is a bug in an engine's code, refused rather than escaped.
  for (const pattern of rules.execDenied) {
    if (/["\n\r\0]/.test(pattern) || /(^|[^\\])(\\\\)*\\$/.test(pattern)) {
      throw new FactoryError("internal-error", `an exec pattern the profile can't hold: ${JSON.stringify(pattern)}`);
    }
  }

  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    rule("allow file-write*", [
      subpath(p.clone),
      subpath(p.runTmp),
      ...sandbox.writable.map(subpath),
      ...p.extraWritable.map(subpath),
      literal("/dev/null"),
      literal("/dev/zero"),
      literal("/dev/dtracehelper"),
      literal("/dev/tty"),
      `(regex #"^/dev/fd/")`,
      literal("/dev/ptmx"),
    ]),
    rule("deny file-read*", [...ofGroups(["code-root"]), ...aboveRepo.map(subpath)]),
    `(allow file-read* ${subpath(p.repo)})`,
    rule("deny file-read* file-write*", [
      ...ofGroups(["workspace", "factories", "worktrees", "factory-config", "plugin"]),
      ...otherDenyRead.map(subpath),
      ...ofGroups(["credentials"]),
      ...rules.ownerPrivate.flatMap(ownerPrivate),
      ...sandbox.denied.map(subpath),
    ]),
    rule("allow file-read* file-write*", [subpath(p.clone), subpath(p.runTmp), ...sandbox.allowBack.map(subpath)]),
    ...(readOnly.length > 0 ? [rule("deny file-write*", readOnly)] : []),
    ...sandbox.readOnly.except.map((path) => `(allow file-write* ${subpath(path)})`),
    // A step before the worker (the login) needs only the run temp: the clone is the worker's.
    ...(o.cloneWritable === false ? [`(deny file-write* ${subpath(p.clone)})`] : []),
    rule("allow file-read-metadata", [...above].map(literal)),
    `(deny file-write* ${subpath(p.repo)})`,
    // The sandbox matches an exec by its real path, so these catch a program reached through a
    // symlink of another name too, and by name wherever it is. Literal denies of the git-core
    // helpers would add nothing, and would deny git itself: most of them (store, cache) are
    // symlinks to the git binary. `gh` hands out its Keychain token (`gh auth token`). A copy under
    // another name still runs: denying exec from every folder a worker can write is ruled out, since
    // builders run their own tests and programs, and that token stays design §15.7's accepted risk.
    // Another engine's program is denied too: a worker runs only its own engine's.
    rule("deny process-exec", [
      `(regex #"/git-credential-[^/]*$")`,
      `(regex #"/docker-credential-[^/]*$")`,
      `(regex #"/gh$")`,
      ...rules.execDenied.map((pattern) => `(regex #"${pattern}")`),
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
