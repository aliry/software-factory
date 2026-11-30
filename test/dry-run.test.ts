import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { ROLES, loadConfig } from "../src/config/resolve.ts";
import { loadPatterns } from "../src/guard/patterns.ts";
import { baseText, promotionDirs, withBase } from "../src/guard/scan.ts";
import { layout } from "../src/lib/paths.ts";
import { runOk } from "../src/lib/proc.ts";
import { preflight } from "../src/run/preflight.ts";
import { composePrompt, promptSources, resolveRole } from "../src/run/roles.ts";
import { runBin } from "./helpers/cli.ts";
import { installFakeClaude } from "./helpers/fake-claude.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import { copilotProgram } from "../src/engines/copilot.ts";
import { gitEnv, tempHome } from "./helpers/tmp.ts";

/*
 * A dry run of the whole factory, as the trial would set it up: `factory-init sf-trial`, its
 * settings checked, then a dry run of every role. The fake `claude` answers `auth status` only:
 * nothing here starts a worker.
 */

/** The role table (Global Constraints, design §5.2): each role's default model and effort. */
const TABLE: Record<string, { model: string; effort: string }> = {
  architect: { model: "opus", effort: "xhigh" },
  "design-checker": { model: "fable", effort: "high" },
  "design-reviewer": { model: "fable", effort: "high" },
  builder: { model: "sonnet", effort: "high" },
  "task-reviewer": { model: "opus", effort: "xhigh" },
  "architecture-reviewer": { model: "fable", effort: "high" },
  "security-reviewer": { model: "fable", effort: "high" },
  "scenario-writer": { model: "opus", effort: "medium" },
  verifier: { model: "opus", effort: "medium" },
  "stand-in-builder": { model: "sonnet", effort: "high" },
  "final-reviewer": { model: "opus", effort: "xhigh" },
  "board-product": { model: "opus", effort: "xhigh" },
  "board-architecture": { model: "fable", effort: "xhigh" },
  "board-risk": { model: "fable", effort: "xhigh" },
};

/** The open roles (R22). */
const OPEN = ["architect", "builder", "design-checker", "stand-in-builder", "task-reviewer"];

/** Every path under `dir`, relative, with each file's size and sha256 and each link's target. */
function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      const rel = relative(dir, p);
      if (st.isDirectory()) {
        out.push(`${rel}/`);
        walk(p);
      } else if (st.isSymbolicLink()) {
        out.push(`${rel} -> ${readlinkSync(p)}`);
      } else if (st.isFile()) {
        out.push(`${rel} ${st.size} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
      } else {
        out.push(`${rel} (other)`);
      }
    }
  };
  walk(dir);
  return out;
}

const darwin = { skip: process.platform !== "darwin" };

test("factory-init sf-trial, its settings, and a dry run of every role, which makes nothing", darwin, (t) => {
  const home = tempHome(t);
  // The stand-in copilot shadows any real one: factory-init checks its version.
  const bin = installStandIn(t, "copilot", {}, installFakeClaude(t, { authStatus: { exit: 0, out: '{"loggedIn": true}\n' } }));
  const env: NodeJS.ProcessEnv = { ...gitEnv(home), PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}` };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CLAUDE_PROJECT_DIR;
  assert.equal(copilotProgram(env), join(bin, "copilot"));
  // The workers' folder, logged in as far as the fake says.
  mkdirSync(join(home, ".config/software-factory/claude"), { recursive: true });

  const repo = join(home, "repos/sf-trial");
  const init = runBin("factory-init", ["sf-trial", "--repo", repo], { env, cwd: home });
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /^check worker-login: ok$/m);
  const workspace = join(home, "factories/sf-trial");

  const check = runBin("factory-config", ["check"], { env, cwd: workspace });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(check.stdout, "");

  const brief = join(workspace, "briefs/dry-run.md");
  mkdirSync(join(workspace, "briefs"), { recursive: true });
  writeFileSync(brief, "# One task\n\nAdd a command that prints a synthetic greeting, with its test.\n");
  // Commit the brief, as the coordinator would, so the workspace is as a run would find it.
  runOk("git", ["-C", workspace, "add", "briefs"], { env: gitEnv(home) });
  runOk("git", ["-C", workspace, "commit", "-q", "-m", "a brief"], { env: gitEnv(home) });

  const before = listing(home);
  assert.deepEqual(Object.keys(TABLE).sort(), [...ROLES].sort(), "the table names every built-in role");
  for (const role of ROLES) {
    const r = runBin("factory-run", [role, "--brief", brief, "--base", "main", "--dry-run"], { env, cwd: workspace });
    assert.equal(r.status, 0, `${role}: ${r.stderr}`);
    assert.equal(r.stdout.split("\n")[0], `would run r0001 ${role}`);
    const want = TABLE[role];
    assert.ok(want, role);
    assert.match(r.stdout, new RegExp(`^model: ${want.model}$`, "m"), role);
    assert.match(r.stdout, new RegExp(`^effort: ${want.effort}$`, "m"), role);
  }
  assert.deepEqual(listing(home), before, "a dry run changed the temp HOME");

  // Every open role's composed prompt passes the leak scan the runner makes before each run.
  const l = layout(env);
  const c = loadConfig(workspace, l);
  const main = runOk("git", ["-C", repo, "rev-parse", "main"], { env: gitEnv(home) }).stdout.trim();
  const set = withBase(loadPatterns(workspace, c), baseText(repo, [main], env, { paths: promotionDirs(c) }));
  const commonPath = join(l.pluginRoot, "roles/_common.md");
  const common = readFileSync(commonPath, "utf8");
  const open: string[] = [];
  for (const name of ROLES) {
    const role = resolveRole(name, workspace, l.pluginRoot);
    if (role.clearance !== "open") continue;
    open.push(name);
    const prompt = { text: composePrompt(common, role), sources: promptSources(commonPath, common, role) };
    assert.doesNotThrow(
      () => preflight({ role, prompt, briefText: "", inputs: [], workspace, repo, pluginRoot: l.pluginRoot, set }),
      name,
    );
  }
  assert.deepEqual(open.sort(), OPEN);
});
