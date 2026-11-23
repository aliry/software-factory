import { mkdirSync, writeFileSync } from "node:fs";
import { FactoryError } from "../lib/errors.ts";
import { runOk } from "../lib/proc.ts";
import { ownerGitEnv } from "../run/clone.ts";
import type { Action } from "./plan.ts";

/**
 * Carries out `planInit`'s actions in order, as the owner, with git's location variables dropped
 * (`ownerGitEnv`). A write never replaces a file (`wx`), so a file that appeared since the plan
 * stops it. The first failure throws, and what was done before it stays.
 */
export function applyInit(actions: Action[], env: NodeJS.ProcessEnv = process.env): void {
  const gitEnv = ownerGitEnv(env);
  for (const a of actions) {
    if (a.kind === "mkdir") mkdirSync(a.path, { recursive: true });
    else if (a.kind === "write") writeFileSync(a.path, a.detail ?? "", { flag: "wx" });
    else if (a.kind === "git-init") {
      runOk("git", ["init", "-q", "-b", a.detail ?? "main", "--", a.path], { env: gitEnv });
    } else if (a.kind === "git-commit") {
      if (a.detail === undefined) throw new FactoryError("internal-error", `no message for the commit in ${a.path}`);
      runOk("git", ["-C", a.path, "add", "-A"], { env: gitEnv });
      runOk("git", ["-C", a.path, "commit", "-q", "-m", a.detail], { env: gitEnv });
    }
  }
}
