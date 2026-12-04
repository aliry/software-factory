import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { copilotCache, copilotHome } from "../src/engines/copilot.ts";
import { layout, realpathLoose } from "../src/lib/paths.ts";
import { factory, PROJECT, record, runDir, runIn, until, writeToken } from "./helpers/factory.ts";
import type { Factory, Ran } from "./helpers/factory.ts";
import { installStandIn } from "./helpers/stand-in.ts";
import { tempDir } from "./helpers/tmp.ts";

/*
 * S38 (spec 8.6, 10.1 #8's first half), a pin of 0.3.0's code (R128): two live Copilot runs each
 * keep their own home and cache, and the sandbox denies each the other's.
 */

/** A worker `shell`: it fills its own cache, waits for `ready`, then reads and lists its own home and cache and its peer's, and only then shows `isolation.txt`. */
function probeScript(ready: string): string {
  return [
    'own=$(dirname "$COPILOT_HOME")',
    'dir=$(dirname "$own")',
    'case $(basename "$own") in r0001.tmp) peer="$dir/r0002.tmp" ;; *) peer="$dir/r0001.tmp" ;; esac',
    'mkdir -p "$COPILOT_CACHE_HOME" && echo cached > "$COPILOT_CACHE_HOME/entry"',
    `while [ ! -e '${ready}' ]; do sleep 0.05; done`,
    "probe() {",
    '  if out=$(cat "$2/copilot-home/settings.json" 2>&1); then echo "$1 read ok"; else echo "$1 read denied: $out"; fi',
    '  if out=$(ls "$2/copilot-cache" 2>&1); then echo "$1 list ok: $out"; else echo "$1 list denied: $out"; fi',
    "}",
    '{ probe own "$own"; probe peer "$peer"; } > .factory-output/isolation.part',
    // Renamed whole, so `isolation.txt` appears only once all four probes are done and the test holds both runs live until then.
    "mv .factory-output/isolation.part .factory-output/isolation.txt",
  ].join("\n");
}

test("S38: two live Copilot runs each read their own home and cache, and are denied the other's", { skip: process.platform !== "darwin" }, async (t) => {
  const gate = tempDir(t);
  const ready = join(gate, "ready");
  const go = join(gate, "go");
  const f = factory(t);
  f.env.PATH = `${f.bin}:/usr/bin:/bin`;
  const profile = layout({ HOME: f.home }).profileFile;
  mkdirSync(dirname(profile), { recursive: true });
  const lines = [
    "roles.task-reviewer.engine: copilot",
    "engines.copilot.models.sonnet: claude-sonnet-0.test",
    "engines.copilot.models.opus: claude-opus-0.test",
  ];
  writeFileSync(profile, `# Profile\n\n\`\`\`factory\n${lines.join("\n")}\n\`\`\`\n`);
  writeToken(f.home);
  installStandIn(t, "copilot", { shell: probeScript(ready), waitFor: go }, f.bin);

  // Under the default parallel.checks of 3, no key set: both task reviewers run at once.
  const args = ["--model", "opus", "--effort", "xhigh"];
  const runs = [runIn(f, "task-reviewer", args), runIn(f, "task-reviewer", args)];
  try {
    await isolation(f, runs, ready, go);
  } finally {
    writeFileSync(ready, "");
    writeFileSync(go, "");
    await Promise.allSettled(runs);
  }
});

async function isolation(f: Factory, runs: Promise<Ran>[], ready: string, go: string): Promise<void> {
  const runTmp = (id: string): string => realpathLoose(join(f.worktreesRoot, PROJECT, `${id}.tmp`));
  const ids = ["r0001", "r0002"];
  await until(() => ids.every((id) => existsSync(join(copilotCache(runTmp(id)), "entry"))));
  for (const id of ids) assert.ok(existsSync(join(copilotHome(runTmp(id)), "settings.json")), `${id}'s home is staged while both are live`);
  writeFileSync(ready, "");
  await until(() => ids.every((id) => existsSync(join(f.clone(id), ".factory-output/isolation.txt"))));
  writeFileSync(go, "");

  for (const r of await Promise.all(runs)) assert.equal(r.code, 0, r.stderr);
  for (const id of ids) {
    const rec = record(f, id);
    assert.deepEqual([rec.engine, rec.state], ["copilot", "done"], id);
    const lines = readFileSync(join(runDir(f, id), "output/isolation.txt"), "utf8").trimEnd().split("\n");
    assert.equal(lines.length, 4, lines.join("\n"));
    assert.equal(lines[0], "own read ok", id);
    assert.equal(lines[1], "own list ok: entry", id);
    assert.match(lines[2] ?? "", /^peer read denied: .*Operation not permitted/, id);
    assert.match(lines[3] ?? "", /^peer list denied: .*Operation not permitted/, id);
  }
}
