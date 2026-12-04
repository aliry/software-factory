import { repoHooks } from "../init/permissions.ts";
import { ownerGitEnv } from "../run/clone.ts";
import { FactoryError } from "./errors.ts";
import { run, runCapped } from "./proc.ts";
import type { RunResult } from "./proc.ts";

/*
 * git as the narrow tools (`factory-branch`, `factory-land`, `factory-push`) run it in the product
 * repo, its worktrees and its main checkout: the one place their pins are written. Every call names
 * its folder by `-C`, pins the repo's own hooks folder (`-c core.hooksPath=<repoHooks>`) and turns
 * fsmonitor off (`-c core.fsmonitor=false`), whatever a config says, so no hook or monitor a work
 * tree holds ever runs; it turns replace refs off (`-c core.useReplaceRefs=false`; R192), since a
 * replace ref in the repo, whoever made it (the owner, a hook-less import, a later widened rule),
 * makes a read see another commit than the one the tools land; a read adds `--no-optional-locks`, so it writes
 * nothing; and git gets the owner's environment less any GIT_* or XDG_* variable (`ownerGitEnv`).
 */

export interface PinnedRunOptions {
  /** Variables added to the scrubbed environment. */
  env?: NodeJS.ProcessEnv;
  /** A time limit, in milliseconds. */
  timeoutMs?: number;
  /** Text on git's standard input (not with `timeoutMs`). */
  input?: string;
}

export interface PinnedGit {
  /** The product repo's own hooks folder, which every call pins. */
  hooks: string;
  /** The environment every call gets: the owner's, less any GIT_* or XDG_* variable. */
  env: NodeJS.ProcessEnv;
  /**
   * `git -C <dir> <pins> <args>`. `env` adds variables to the scrubbed environment; `timeoutMs`
   * runs it in a process group of its own, with no terminal, killed at the limit (`runCapped`).
   */
  run: (dir: string, args: string[], o?: PinnedRunOptions) => RunResult & { timedOut?: boolean };
  /** `run` with `--no-optional-locks`: a read, which writes nothing in the repo. */
  read: (dir: string, args: string[], o?: PinnedRunOptions) => RunResult;
}

/** The pins for `repo`, the recorded product repo's path: its hooks folder (`repoHooks`) and the scrubbed env. */
export function pinnedGit(repo: string, env: NodeJS.ProcessEnv): PinnedGit {
  const hooks = repoHooks(repo, env);
  const gitEnv = ownerGitEnv(env);
  const argv = (dir: string, args: string[]): string[] => [
    "-C",
    dir,
    "-c",
    `core.hooksPath=${hooks}`,
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.useReplaceRefs=false",
    ...args,
  ];
  const runIn: PinnedGit["run"] = (dir, args, o = {}) => {
    const e = { ...gitEnv, ...o.env };
    if (o.timeoutMs !== undefined) return runCapped("git", argv(dir, args), { env: e, timeoutMs: o.timeoutMs });
    return run("git", argv(dir, args), { env: e, input: o.input });
  };
  return {
    hooks,
    env: gitEnv,
    run: runIn,
    read: (dir, args, o) => runIn(dir, ["--no-optional-locks", ...args], o),
  };
}

/**
 * `git-failed` (70), with git's first `error:` or `fatal:` line, else its last line. Never for a
 * command that may print a URL.
 */
export function gitFailed(what: string, r: RunResult): FactoryError {
  const lines = r.stderr.trim().split("\n");
  const said = lines.find((l) => /^(?:error|fatal): /.test(l)) ?? lines.at(-1) ?? "";
  return new FactoryError("git-failed", `${what}${said === "" ? "" : `: ${said}`}`, 70);
}
