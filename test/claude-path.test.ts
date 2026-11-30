import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { copilotEngine } from "../src/engines/copilot.ts";
import { realpathLoose } from "../src/lib/paths.ts";
import { sbplString } from "../src/run/profile.ts";
import { factory, PROJECT, runDir, runIn } from "./helpers/factory.ts";
import type { Factory } from "./helpers/factory.ts";

/*
 * The 0.2.0 Claude path, pinned (spec 10.3, R95): a Claude worker's environment, argv, sandbox
 * profile and steps' profile, as 0.2.0 has them, every machine-specific path a placeholder.
 */

const plugin = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const FIXTURES = join(plugin, "test/fixtures/claude-0.2.0");

const fixture = (name: string): string => readFileSync(join(FIXTURES, name), "utf8");

const dashed = (path: string): string => path.replace(/[^a-zA-Z0-9]/g, "-");

/**
 * `text` with this test's machine-specific paths as placeholders, longest first: the realpathed
 * HOME dashed (as the worker's log folder spells it) as `<home->`, the realpathed repo as `<repo>`,
 * the realpathed and the given HOME as `<home>`, `bin` as `<bin>`, the plugin root as `<plugin>`,
 * `PROJECT` as `<project>`, the temp root (the folder holding HOME, the repo and `bin`) as `<tmp>`,
 * and each folder above the temp root, as a whole `(literal "…")`, as `<above-tmp>`.
 */
export function templated(f: Factory, bin: string, text: string): string {
  const home = realpathSync(f.home);
  const repo = realpathSync(f.repo);
  const realBin = realpathSync(bin);
  const root = dirname(home);
  assert.ok(
    dirname(repo) === root && dirname(realBin) === root,
    `HOME (${home}), the repo (${repo}) and bin (${realBin}) must share one parent`,
  );
  // The taken clone's (`r0001.runner/clone`) is the longest folder the profiles name by its dashed
  // name, which they spell realpathed (the clone isn't made yet, so its realpathed folders).
  const clone = dashed(realpathLoose(`${f.clone("r0001")}.runner/clone`));
  assert.ok(clone.length <= 200, `the clone's dashed name passes 200 characters: ${clone}`);
  const pairs: [string, string][] = [
    [dashed(home), "<home->"],
    [repo, "<repo>"],
    [home, "<home>"],
    [f.home, "<home>"],
    [realBin, "<bin>"],
    [bin, "<bin>"],
    [plugin, "<plugin>"],
    [PROJECT, "<project>"],
    [root, "<tmp>"],
  ];
  pairs.sort((a, b) => b[0].length - a[0].length);
  let out = text;
  for (const [from, to] of pairs) out = out.split(from).join(to);
  for (let d = dirname(root); d !== dirname(d); d = dirname(d)) {
    out = out.split(`(literal "${d}")`).join(`(literal "<above-tmp>")`);
  }
  return out;
}

/**
 * The profile's blocks: each line starting `(` is a head, the indented lines under it its items,
 * as a sorted set (duplicates dropped), the block's one closing `)` taken off its last item.
 */
export function blocksOf(profile: string): { head: string; items: string[] }[] {
  const blocks: { head: string; items: string[] }[] = [];
  for (const line of profile.split("\n")) {
    if (line.startsWith("(")) blocks.push({ head: line, items: [] });
    else if (line.startsWith(" ") && blocks.length > 0) blocks[blocks.length - 1]!.items.push(line.trim());
  }
  return blocks.map(({ head, items }) => {
    const last = items.length - 1;
    if (last >= 0 && items[last]!.endsWith(")")) items[last] = items[last]!.slice(0, -1);
    return { head, items: [...new Set(items)].sort() };
  });
}

/**
 * A 0.2.0 profile fixture's blocks with what S26 and S29 add for a Claude worker, computed from
 * `copilotEngine` and templated: a `(subpath …)` per entry of its `ownerPrivate` in the private
 * places' rule, and a `(regex #"…")` per entry of its `execPatterns` in the exec rule. Nothing else.
 */
function withCopilotAdded(f: Factory, fixtureText: string): { head: string; items: string[] }[] {
  const added = new Map<string, string[]>([
    [
      "(deny file-read* file-write*",
      copilotEngine.ownerPrivate(f.home).map((entry) => templated(f, f.bin, `(subpath ${sbplString(realpathLoose(entry))})`)),
    ],
    ["(deny process-exec", copilotEngine.execPatterns.map((pattern) => `(regex #"${pattern}")`)],
  ]);
  const blocks = blocksOf(fixtureText);
  for (const head of added.keys()) {
    assert.equal(blocks.filter((b) => b.head === head).length, 1, `the fixture has one ${head} rule`);
  }
  return blocks.map(({ head, items }) => ({ head, items: [...new Set([...items, ...(added.get(head) ?? [])])].sort() }));
}

function claudeFactory(t: TestContext): Factory {
  const f = factory(t, { commit: { path: "greeting.txt", content: "hello\n" } });
  f.env = { ...f.env, PATH: `${f.bin}:/usr/bin:/bin`, LANG: "en_US.UTF-8", TERM: "xterm-256color", USER: "someone" };
  return f;
}

async function dryRun(f: Factory): Promise<string> {
  const r = await runIn(f, "builder", ["--dry-run"]);
  assert.equal(r.code, 0, r.stderr);
  return r.stdout;
}

test("a Claude worker's environment is 0.2.0's, by name and value", async (t) => {
  const f = claudeFactory(t);
  const out = await dryRun(f);
  const env = out
    .split("\n")
    .filter((l) => l.startsWith("env: "))
    .map((l) => templated(f, f.bin, l))
    .sort();
  assert.deepEqual(env, fixture("env.txt").trimEnd().split("\n"));
});

test("a Claude worker's argv is 0.2.0's", async (t) => {
  const f = claudeFactory(t);
  const out = await dryRun(f);
  const line = out.split("\n").find((l) => l.startsWith("argv: "));
  assert.ok(line !== undefined, out);
  const argv = JSON.parse(templated(f, f.bin, line.slice("argv: ".length))) as string[];
  assert.deepEqual(argv, JSON.parse(fixture("argv.json")) as string[]);
});

test("a Claude worker's profile is 0.2.0's, rule by rule, with S26 and S29's additions", async (t) => {
  const f = claudeFactory(t);
  const out = await dryRun(f);
  const at = out.indexOf("\nprofile:\n");
  assert.ok(at >= 0, out);
  const profile = templated(f, f.bin, out.slice(at + "\nprofile:\n".length));
  assert.deepEqual(blocksOf(profile), withCopilotAdded(f, fixture("profile.sb")));
});

test("the steps' profile of a Claude run is 0.2.0's, rule by rule, with S26 and S29's additions", async (t) => {
  const f = claudeFactory(t);
  const r = await runIn(f, "builder");
  assert.equal(r.code, 0, r.stderr);
  const steps = templated(f, f.bin, readFileSync(join(runDir(f, "r0001"), "steps.sb"), "utf8"));
  assert.deepEqual(blocksOf(steps), withCopilotAdded(f, fixture("steps.sb")));
});
