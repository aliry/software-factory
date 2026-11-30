import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { isWithin } from "../../src/lib/paths.ts";

/** The plugin's root: this checkout. */
const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * A qualified run id (`<project>.<run-id>`) of a project named after this test process, which no
 * other process's run carries: tests that look for a run's processes run side by side.
 */
export const TEST_RUN = `t${process.pid}.r0001`;

/**
 * A fresh folder, realpathed (so /var resolves to /private/var), removed after the test. It
 * refuses a temp folder under the plugin root: a worker's `PATH` drops every entry there, so a
 * stand-in `copilot` installed there would not shadow a real one further on the runner's `PATH`.
 */
export function tempDir(t: TestContext): string {
  if (isWithin(resolve(tmpdir()), PLUGIN_ROOT)) {
    throw new Error("TMPDIR is under the plugin root, where a worker's PATH would drop the stand-ins: set it elsewhere");
  }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "sf-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A temp HOME whose .gitconfig names a test identity, and turns off git's automatic maintenance:
 * a commit or merge would otherwise start a detached `git maintenance run --auto`, which can still
 * be repacking when the test removes its folder. With `name`, HOME is a folder of that name in it.
 */
export function tempHome(t: TestContext, name?: string): string {
  let home = tempDir(t);
  if (name !== undefined) {
    home = join(home, name);
    mkdirSync(home);
  }
  const config = "[user]\n\tname = Test\n\temail = test@example.invalid\n[maintenance]\n\tauto = false\n";
  writeFileSync(join(home, ".gitconfig"), config);
  return home;
}

/** Variables that would point git at another repo, index or object store. */
const GIT_LOCATION_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

/**
 * The environment for git under a temp HOME: no system config, no XDG config, none of the
 * parent's repo locations or author and committer identities, and no run marker (so the suite
 * behaves the same when it runs inside a worker).
 */
export function gitEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
  delete env.XDG_CONFIG_HOME;
  delete env.GIT_CONFIG_GLOBAL;
  delete env.FACTORY_RUN;
  for (const key of Object.keys(env)) {
    if (GIT_LOCATION_VARS.includes(key) || key.startsWith("GIT_AUTHOR_") || key.startsWith("GIT_COMMITTER_")) {
      delete env[key];
    }
  }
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

/** Every path under `dir`, `/`-joined and relative, with each file's bytes as hex; links by target. */
export function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      const rel = relative(dir, p);
      if (st.isDirectory()) {
        out.push(`${rel}/`);
        walk(p);
      } else if (st.isFile()) out.push(`${rel} ${readFileSync(p).toString("hex")}`);
      else out.push(`${rel} (other)`);
    }
  };
  walk(dir);
  return out;
}
