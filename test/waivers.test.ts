import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TestContext } from "node:test";
import {
  appendWaiver,
  CHECK_ITEMS,
  checkSaid,
  formatWaiverBlock,
  parseWaiverItems,
  readWaivers,
  waivedSet,
  waiverFloor,
} from "../src/bar/waivers.ts";
import type { WaiverEvent } from "../src/bar/waivers.ts";
import { recordProject, recordedProject } from "../src/config/repo-record.ts";
import { FactoryError } from "../src/lib/errors.ts";
import { pluginVersion } from "../src/lib/version.ts";
import { runOk } from "../src/lib/proc.ts";
import { withLock } from "../src/run/lock.ts";
import { gitEnv, tempDir, tempHome } from "./helpers/tmp.ts";

/*
 * The waivers store (spec 5.2; S41, S64; 10.1 #4's store, #6; R153, R160): one append-only file per
 * work under `<config>/waivers/<project>/`, written whole under its lock and read only through
 * `lstat`.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUILDERS = ["builder", "stand-in-builder", "ios-builder"];
const SAID = "this export is for me alone, on this laptop; skip the security review for this one";

/** A config folder as `factory-init` leaves it: `waivers/<project>/` made. */
function config(t: TestContext, project = "notesapp"): { configRoot: string; dir: string } {
  const home = tempHome(t);
  const configRoot = join(home, ".config/software-factory");
  const dir = join(configRoot, "waivers", project);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return { configRoot, dir };
}

/** A local `Date` at `stamp` (`YYYY-MM-DD HH:MM`). */
function at(stamp: string): () => Date {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(stamp);
  assert.ok(m);
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  return () => new Date(y, mo - 1, d, h, mi);
}

function refusal(code: string, exitCode: number, msg?: RegExp): (e: unknown) => boolean {
  return (e: unknown) => {
    assert.ok(e instanceof FactoryError, String(e));
    assert.equal(e.code, code, e.message);
    assert.equal(e.exitCode, exitCode);
    if (msg) assert.match(e.message, msg);
    return true;
  };
}

const waive = (items: string[], said = SAID): WaiverEvent => ({ at: "", kind: "waive", items, said });
const restore = (items: string[]): WaiverEvent => ({ at: "", kind: "restore", items });

describe("parseWaiverItems", () => {
  test("takes every item of 5.2, the preset, and a role's effort or model", () => {
    for (const item of [...CHECK_ITEMS, "prototype", "effort:verifier=low", "model:architect=sonnet"]) {
      assert.deepEqual(parseWaiverItems(item, { builders: BUILDERS }), [item]);
    }
    assert.deepEqual(parseWaiverItems("security-review,effort:security-reviewer=medium", { builders: BUILDERS }), [
      "security-review",
      "effort:security-reviewer=medium",
    ]);
    assert.deepEqual(CHECK_ITEMS, [
      "design-check",
      "design-review",
      "design-security-review",
      "architecture-review",
      "security-review",
      "scenarios",
      "final-review",
    ]);
  });

  test("refuses the task review, a custom role, Fable on a builder, an unknown effort and anything else", () => {
    for (const item of ["task-review", "effort:ios-builder=low", "model:builder=fable", "effort:verifier=extreme", "bogus"]) {
      assert.throws(() => parseWaiverItems(item, { builders: BUILDERS }), refusal("bad-waiver-item", 64), item);
    }
    assert.throws(() => parseWaiverItems("task-review", { builders: BUILDERS }), refusal("bad-waiver-item", 64, /never waivable/));
    for (const list of ["", "security-review,", "model:verifier=haiku", "model:stand-in-builder=claude-fable-5"]) {
      assert.throws(() => parseWaiverItems(list, { builders: BUILDERS }), refusal("bad-waiver-item", 64), list);
    }
  });
});

describe("checkSaid", () => {
  test("refuses empty and over 500 bytes; 500 bytes passes", () => {
    assert.throws(() => checkSaid(""), refusal("usage", 64));
    assert.throws(() => checkSaid("x".repeat(501)), refusal("usage", 64));
    assert.throws(() => checkSaid("é".repeat(250) + "x"), refusal("usage", 64));
    checkSaid("x".repeat(500));
    checkSaid("é".repeat(250));
  });
});

describe("the waivers file", () => {
  test("is under <project> from the workspace's git config, never factory.md's", (t) => {
    const { configRoot } = config(t, "notesapp");
    mkdirSync(join(configRoot, "waivers", "othername"));
    const home = dirname(dirname(configRoot));
    const env = gitEnv(home);
    const ws = join(tempDir(t), "ws");
    mkdirSync(ws);
    runOk("git", ["init", "-q", ws], { env });
    writeFileSync(join(ws, "factory.md"), "---\nproject: othername\n---\n");
    recordProject(ws, "notesapp", env);
    const project = recordedProject(ws, env);
    assert.equal(project, "notesapp");
    appendWaiver({ configRoot }, project, "notesexport", waive(["security-review"]), { now: at("2026-12-03 10:14") });
    assert.ok(existsSync(join(configRoot, "waivers/notesapp/notesexport.md")));
    assert.deepEqual(readdirSync(join(configRoot, "waivers/othername")), []);
    assert.deepEqual(
      readWaivers({ configRoot }, project, "notesexport").map((e) => e.items),
      [["security-review"]],
    );
  });

  test("is 5.2's record, byte for byte: the first block under the heading, each later block appended", (t) => {
    const { configRoot, dir } = config(t);
    const l = { configRoot };
    appendWaiver(l, "notesapp", "notesexport", waive(["security-review"]), { now: at("2026-12-03 10:14") });
    const v = pluginVersion(root);
    const first =
      "# Waivers: notesexport\n\n" +
      "## 2026-12-03 10:14 · waive\n" +
      "- items: security-review\n" +
      `- said: "${SAID}"\n` +
      `- by: factory-bar ${v}, at the owner's prompt\n`;
    assert.equal(readFileSync(join(dir, "notesexport.md"), "utf8"), first);
    appendWaiver(l, "notesapp", "notesexport", restore(["security-review"]), { now: at("2026-12-03 16:40") });
    const both = first + "\n## 2026-12-03 16:40 · restore\n- items: security-review\n";
    assert.equal(readFileSync(join(dir, "notesexport.md"), "utf8"), both);
    assert.equal(both.replace(`factory-bar ${v},`, "factory-bar 0.5.0,"), [
      "# Waivers: notesexport",
      "",
      "## 2026-12-03 10:14 · waive",
      "- items: security-review",
      '- said: "this export is for me alone, on this laptop; skip the security review for this one"',
      "- by: factory-bar 0.5.0, at the owner's prompt",
      "",
      "## 2026-12-03 16:40 · restore",
      "- items: security-review",
      "",
    ].join("\n"));
    assert.deepEqual(readWaivers(l, "notesapp", "notesexport"), [
      { at: "2026-12-03 10:14", kind: "waive", items: ["security-review"], said: SAID },
      { at: "2026-12-03 16:40", kind: "restore", items: ["security-review"] },
    ]);
    assert.deepEqual(readdirSync(dir).sort(), ["notesexport.md"]);
  });

  test("formatWaiverBlock gives a restore no said line, and quotes the owner's words whole", () => {
    assert.equal(formatWaiverBlock({ at: "2026-12-03 16:40", kind: "restore", items: ["scenarios"] }), "## 2026-12-03 16:40 · restore\n- items: scenarios\n");
    const block = formatWaiverBlock({ at: "2026-12-03 10:14", kind: "waive", items: ["scenarios"], said: 'say "no"\nthen go' });
    assert.match(block, /^- said: "say \\"no\\"\\nthen go"$/m);
  });

  test("a work with no file has no waivers", (t) => {
    const { configRoot } = config(t);
    assert.deepEqual(readWaivers({ configRoot }, "notesapp", "notesexport"), []);
  });

  test("is refused with no waivers/<project> folder: init makes it, the store never does", (t) => {
    const { configRoot } = config(t);
    assert.throws(
      () => appendWaiver({ configRoot }, "otherapp", "notesexport", waive(["scenarios"])),
      refusal("waiver-unreadable", 65),
    );
    assert.equal(existsSync(join(configRoot, "waivers/otherapp")), false);
  });

  test("writes only what its reader takes: a bad item, no owner's words or words on a restore are refused, nothing written", (t) => {
    const { configRoot, dir } = config(t);
    const l = { configRoot };
    appendWaiver(l, "notesapp", "notesexport", waive(["scenarios"]), { now: at("2026-12-03 10:14") });
    const before = readFileSync(join(dir, "notesexport.md"), "utf8");
    const forged = `scenarios\n- said: "x"\n- by: factory-bar 0.5.0, at the owner's prompt\n\n## 2026-12-03 10:15 · waive\n- items: prototype`;
    const cases: [WaiverEvent, string, number][] = [
      [restore([]), "bad-waiver-item", 64],
      [waive([]), "bad-waiver-item", 64],
      [restore(["task-review"]), "bad-waiver-item", 64],
      [waive(["bogus"]), "bad-waiver-item", 64],
      [waive(["scenarios,prototype"]), "bad-waiver-item", 64],
      [waive([forged]), "bad-waiver-item", 64],
      [{ at: "", kind: "waive", items: ["scenarios"] }, "usage", 64],
      [waive(["scenarios"], ""), "usage", 64],
      [waive(["scenarios"], "x".repeat(501)), "usage", 64],
      [{ at: "", kind: "restore", items: ["scenarios"], said: SAID }, "usage", 64],
    ];
    for (const [ev, code, exitCode] of cases) {
      assert.throws(() => appendWaiver(l, "notesapp", "notesexport", ev), refusal(code, exitCode));
      assert.equal(readFileSync(join(dir, "notesexport.md"), "utf8"), before);
    }
    assert.deepEqual(readdirSync(dir).sort(), ["notesexport.md"]);
  });

  test("keeps the owner's words whole with a line or paragraph separator in them, and appends after them", (t) => {
    const { configRoot, dir } = config(t);
    const l = { configRoot };
    const said = "first line\u2028second\u2029third";
    appendWaiver(l, "notesapp", "notesexport", waive(["scenarios"], said), { now: at("2026-12-03 10:14") });
    assert.match(readFileSync(join(dir, "notesexport.md"), "utf8"), /^- said: "first line\\u2028second\\u2029third"$/m);
    assert.deepEqual(readWaivers(l, "notesapp", "notesexport")[0]?.said, said);
    appendWaiver(l, "notesapp", "notesexport", restore(["scenarios"]), { now: at("2026-12-03 10:15") });
    assert.deepEqual(readWaivers(l, "notesapp", "notesexport").map((e) => e.kind), ["waive", "restore"]);
  });

  test("never writes a text its reader refuses: a kind that isn't one is refused, nothing written", (t) => {
    const { configRoot, dir } = config(t);
    const l = { configRoot };
    appendWaiver(l, "notesapp", "notesexport", waive(["scenarios"]), { now: at("2026-12-03 10:14") });
    const before = readFileSync(join(dir, "notesexport.md"), "utf8");
    const grant = { at: "", kind: "grant", items: ["scenarios"] } as unknown as WaiverEvent;
    assert.throws(() => appendWaiver(l, "notesapp", "notesexport", grant), refusal("bad-waiver", 65));
    assert.equal(readFileSync(join(dir, "notesexport.md"), "utf8"), before);
    assert.deepEqual(readdirSync(dir).sort(), ["notesexport.md"]);
  });
});

describe("waivedSet and waiverFloor", () => {
  test("waive prototype, restore security-review: every check item but the task review and the security review", () => {
    const set = waivedSet([waive(["prototype"]), restore(["security-review"])]);
    assert.deepEqual([...set].sort(), CHECK_ITEMS.filter((i) => i !== "security-review").sort());
    assert.equal(set.has("task-review"), false);
  });

  test("a waive after a restore waives again; a restore before a waive restores nothing", () => {
    assert.deepEqual([...waivedSet([waive(["scenarios"]), restore(["scenarios"]), waive(["scenarios"])])], ["scenarios"]);
    assert.deepEqual([...waivedSet([restore(["scenarios"]), waive(["scenarios"])])], ["scenarios"]);
  });

  test("an effort or model item lowers that role's floor to its value, never raises it", () => {
    const floor = { model: "fable", effort: "high" as const };
    const set = waivedSet([waive(["effort:security-reviewer=medium", "model:security-reviewer=opus"])]);
    assert.deepEqual(waiverFloor(set, "security-reviewer", floor), { model: "opus", effort: "medium" });
    assert.deepEqual(waiverFloor(set, "verifier", floor), floor);
    const up = waivedSet([waive(["effort:verifier=max", "model:verifier=claude-fable-5"])]);
    assert.deepEqual(waiverFloor(up, "verifier", { model: "opus", effort: "medium" }), { model: "opus", effort: "medium" });
    const two = waivedSet([waive(["effort:builder=medium"]), waive(["effort:builder=low"])]);
    assert.deepEqual(waiverFloor(two, "builder", { model: "sonnet", effort: "high" }), { model: "sonnet", effort: "low" });
  });
});

describe("readWaivers refuses", () => {
  const good = "# Waivers: notesexport\n\n## 2026-12-03 10:14 · waive\n- items: scenarios\n- said: \"x\"\n- by: factory-bar 0.5.0, at the owner's prompt\n";
  const bad: [string, string][] = [
    ["a block with no items line", "# Waivers: notesexport\n\n## 2026-12-03 10:14 · waive\n- said: \"x\"\n- by: factory-bar 0.5.0, at the owner's prompt\n"],
    ["an unknown heading kind", good + "\n## 2026-12-03 11:00 · grant\n- items: scenarios\n"],
    ["an item that doesn't parse", good.replace("- items: scenarios", "- items: scenarios,rm -rf /")],
    ["the task review", good.replace("- items: scenarios", "- items: task-review")],
    ["another work's heading", good.replace("# Waivers: notesexport", "# Waivers: notessync")],
    ["a waive with no said line", "# Waivers: notesexport\n\n## 2026-12-03 10:14 · waive\n- items: scenarios\n"],
    ["a restore with a said line", good + "\n## 2026-12-03 11:00 · restore\n- items: scenarios\n- said: \"x\"\n"],
    ["a said line that isn't quoted", good.replace('- said: "x"', "- said: x")],
    ["a line outside any block", good + "stray\n"],
  ];
  for (const [what, text] of bad) {
    test(`bad-waiver for ${what}`, (t) => {
      const { configRoot, dir } = config(t);
      writeFileSync(join(dir, "notesexport.md"), text);
      assert.throws(() => readWaivers({ configRoot }, "notesapp", "notesexport"), refusal("bad-waiver", 65));
      assert.throws(
        () => appendWaiver({ configRoot }, "notesapp", "notesexport", restore(["scenarios"])),
        refusal("bad-waiver", 65),
      );
      assert.equal(readFileSync(join(dir, "notesexport.md"), "utf8"), text);
    });
  }

  test("waiver-unreadable for the file as a link, the file as a folder, and the <project> folder as a link (R160)", (t) => {
    const { configRoot, dir } = config(t);
    const l = { configRoot };
    const elsewhere = join(tempDir(t), "real.md");
    writeFileSync(elsewhere, "# Waivers: notesexport\n");
    symlinkSync(elsewhere, join(dir, "notesexport.md"));
    assert.throws(() => readWaivers(l, "notesapp", "notesexport"), refusal("waiver-unreadable", 65, /a link/));
    assert.throws(() => appendWaiver(l, "notesapp", "notesexport", restore(["scenarios"])), refusal("waiver-unreadable", 65));
    assert.equal(readFileSync(elsewhere, "utf8"), "# Waivers: notesexport\n");
    rmSync(join(dir, "notesexport.md"));

    mkdirSync(join(dir, "notesexport.md"));
    assert.throws(() => readWaivers(l, "notesapp", "notesexport"), refusal("waiver-unreadable", 65, /a folder/));
    rmSync(join(dir, "notesexport.md"), { recursive: true });

    const real = join(tempDir(t), "forged");
    mkdirSync(real);
    writeFileSync(join(real, "notesexport.md"), "# Waivers: notesexport\n");
    rmSync(dir, { recursive: true });
    symlinkSync(real, dir);
    assert.throws(() => readWaivers(l, "notesapp", "notesexport"), refusal("waiver-unreadable", 65, /a link/));
    assert.throws(() => appendWaiver(l, "notesapp", "notesexport", waive(["scenarios"])), refusal("waiver-unreadable", 65));
    assert.deepEqual(readdirSync(real), ["notesexport.md"]);
  });

  test("a project or slug that isn't one, before any path is made of it", (t) => {
    const { configRoot } = config(t);
    assert.throws(() => readWaivers({ configRoot }, "../notesapp", "notesexport"), refusal("waiver-unreadable", 65));
    assert.throws(() => readWaivers({ configRoot }, "notesapp", "../x"), refusal("waiver-unreadable", 65));
  });
});

describe("the write, under waivers/<project>/.lock", () => {
  test("a reader during the write reads the old file whole, never the temp file; a second writer waits", async (t) => {
    const { configRoot, dir } = config(t);
    const l = { configRoot };
    const file = join(dir, "notesexport.md");
    appendWaiver(l, "notesapp", "notesexport", waive(["scenarios"]), { now: at("2026-12-03 10:14") });
    const old = readFileSync(file, "utf8");
    const own = tempDir(t);
    const started = join(own, "started");
    const mod = pathToFileURL(join(root, "src/bar/waivers.ts")).href;
    const script = [
      `import { writeFileSync } from "node:fs";`,
      `import { appendWaiver } from ${JSON.stringify(mod)};`,
      `const [configRoot, started] = process.argv.slice(1);`,
      `writeFileSync(started, "");`,
      `appendWaiver({ configRoot }, "notesapp", "notesexport", { at: "", kind: "restore", items: ["final-review"] });`,
    ].join("\n");
    let child: ReturnType<typeof spawn> | undefined;
    let exited: Promise<number | null> | undefined;
    let seen = false;
    appendWaiver(l, "notesapp", "notesexport", waive(["final-review"]), {
      now: at("2026-12-03 11:00"),
      faultAt: (point) => {
        assert.equal(point, "temp-written");
        const tmp = join(dir, `.notesexport.md.${process.pid}.tmp`);
        assert.ok(readFileSync(tmp, "utf8").startsWith(old), "the temp file holds the old text and the new block");
        assert.equal(readFileSync(file, "utf8"), old);
        assert.deepEqual(readWaivers(l, "notesapp", "notesexport").map((e) => e.items), [["scenarios"]]);
        child = spawn(process.execPath, ["--input-type=module", "-e", script, configRoot, started], { stdio: "ignore" });
        exited = new Promise((r) => child?.on("exit", (code) => r(code)));
        const end = Date.now() + 15_000;
        while (!existsSync(started) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        assert.ok(existsSync(started));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
        assert.equal(readFileSync(file, "utf8"), old, "the second writer waits on the lock");
        seen = true;
      },
    });
    assert.ok(seen);
    t.after(() => child?.kill("SIGKILL"));
    assert.equal(await exited, 0);
    const events = readWaivers(l, "notesapp", "notesexport");
    assert.deepEqual(
      events.map((e) => [e.kind, e.items]),
      [
        ["waive", ["scenarios"]],
        ["waive", ["final-review"]],
        ["restore", ["final-review"]],
      ],
    );
    assert.deepEqual(readdirSync(dir).sort(), ["notesexport.md"]);
  });

  test("a write that fails after the temp file leaves the old file whole and no temp file", (t) => {
    const { configRoot, dir } = config(t);
    const l = { configRoot };
    appendWaiver(l, "notesapp", "notesexport", waive(["scenarios"]));
    const old = readFileSync(join(dir, "notesexport.md"), "utf8");
    assert.throws(
      () =>
        appendWaiver(l, "notesapp", "notesexport", restore(["scenarios"]), {
          faultAt: () => {
            throw new Error("killed");
          },
        }),
      /killed/,
    );
    assert.equal(readFileSync(join(dir, "notesexport.md"), "utf8"), old);
    assert.deepEqual(readdirSync(dir).sort(), ["notesexport.md"]);
  });

  test("a busy lock is lock-busy naming waivers/<project>/.lock; the runs' message is unchanged", (t) => {
    const { configRoot, dir } = config(t);
    writeFileSync(join(dir, ".lock"), `${process.pid}\n`);
    assert.throws(
      () => appendWaiver({ configRoot }, "notesapp", "notesexport", waive(["scenarios"]), { lockWaitMs: 50 }),
      refusal("lock-busy", 75, new RegExp(`^waivers/notesapp/\\.lock is held by pid ${process.pid} for over 0\\.05 s; `)),
    );
    assert.equal(existsSync(join(dir, "notesexport.md")), false);

    const runs = join(tempDir(t), "runs");
    mkdirSync(runs);
    writeFileSync(join(runs, ".lock"), `${process.pid}\n`);
    assert.throws(
      () => withLock(runs, () => 0, 50),
      (e: unknown) => {
        assert.ok(e instanceof FactoryError);
        assert.equal(
          e.message,
          `runs/.lock is held by pid ${process.pid} for over 0.05 s; a factory-run may be starting, or a --close may be ` +
            "scrubbing: if neither is, remove it (and any runs/.lock.*.takeover folder)",
        );
        return true;
      },
    );
  });
});
