import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

/** A fresh folder, realpathed (so /var resolves to /private/var), removed after the test. */
export function tempDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sf-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A temp HOME whose .gitconfig names a test identity. */
export function tempHome(t: TestContext): string {
  const home = tempDir(t);
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Test\n\temail = test@example.invalid\n");
  return home;
}

/** The environment for git under a temp HOME: no system config and no XDG config from the parent. */
export function gitEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  delete env.XDG_CONFIG_HOME;
  delete env.GIT_CONFIG_GLOBAL;
  return env;
}

/** A git repo on main, made under `home`, holding one commit. */
export function tempRepo(t: TestContext, home: string): string {
  const repo = tempDir(t);
  const git = (...args: string[]): void => {
    execFileSync("git", args, { cwd: repo, env: gitEnv(home), stdio: "pipe" });
  };
  git("init", "-b", "main");
  writeFileSync(join(repo, "README.md"), "# test repo\n");
  git("add", "README.md");
  git("commit", "-m", "initial commit");
  return repo;
}
