import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Spec 9's reference changes for parallel workers (Task 25): one test per ruling.

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (rel: string): string => readFileSync(join(root, rel), "utf8");
const reference = (name: string): string => readRepo(`skills/factory-coordinator/references/${name}`);

/** The text from `from` up to `to` (or the end), failing when `from` isn't there. */
function section(text: string, from: string, to?: string): string {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `no ${from}`);
  const end = to === undefined ? -1 : text.indexOf(to, start + from.length);
  return end < 0 ? text.slice(start) : text.slice(start, end);
}

function says(text: string, where: string, anchors: readonly string[]): void {
  for (const anchor of anchors) assert.ok(text.includes(anchor), `${where} doesn't say ${anchor}`);
}

/** Every line inside a fenced block, and every inline code span outside one. */
function codeOf(text: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) out.push(line);
    else for (const m of line.matchAll(/`([^`]+)`/g)) out.push(m[1] ?? "");
  }
  return out;
}

/** A simple command whose first word is git and a later word exactly `merge` (R145). */
function rawMerge(code: string): boolean {
  return code
    .split(/&&|\|\||[;|]/)
    .map((c) => c.trim().split(/\s+/))
    .some((w) => w[0] === "git" && w.slice(1).includes("merge"));
}

const CHANGED = [
  "final-and-merge.md",
  "small-work.md",
  "onboarding.md",
  "guard-hits.md",
  "changing-course.md",
  "ledger.md",
  "briefs.md",
  "learning.md",
  "design-phase.md",
] as const;

test("no changed reference or the task reviewer names a raw git merge in code, but for the landing's prohibition", () => {
  const keep = "Never another kind of merge here, and never a `git merge` of your own onto the main branch.";
  for (const name of CHANGED) {
    const text = reference(name).split(keep).join("");
    const hits = codeOf(text).filter(rawMerge);
    assert.deepEqual(hits, [], `${name} names a raw merge`);
  }
  assert.deepEqual(codeOf(readRepo("roles/task-reviewer.md")).filter(rawMerge), []);
});

test("final-and-merge.md: the fix wave and the landing merge by factory-merge; landing's new refusals go to the owner", () => {
  const text = reference("final-and-merge.md");
  const wave = section(text, "2. **The", "3. **Exactly one scoped re-review**");
  says(wave, "the fix wave's step 2", ["`factory-merge <run-id>`", "`guard-hit`"]);
  assert.equal(wave.includes("factory-guard work/<slug>..factory/<run-id>`, then"), false);
  const bring = section(text, "3. **Bring it in,**", "4. **Fast-forward the main branch,**");
  says(bring, "the landing's step 3", ["`factory-merge --main <slug>`", "`merge-conflict`", "nothing is written", "`factory-merge <run-id>`", "`not-on-main`"]);
  assert.equal(text.includes("merge --abort"), false, "final-and-merge.md still aborts a merge");
  const land = section(text, "4. **Fast-forward the main branch,**", "Then list the hidden words");
  says(land, "the landing's step 4", ["`unrecorded-merge` or `bad-run-record`", "`no-branch` or `nothing-to-land`"]);
  says(text, "final-and-merge.md", ["Never another kind of merge here, and never a `git merge` of your own onto the main branch."]);
});

test("small-work.md: its one task merges by factory-merge <run-id>", () => {
  const text = reference("small-work.md");
  says(text, "small-work.md", ["5. **The merge into `work/<slug>`,** by `factory-merge <run-id>`", "\nfactory-merge <run-id>\n"]);
  assert.equal(text.includes("factory-guard work/<slug>..factory/<run-id>"), false);
});

test("onboarding.md: the main branch comes in by factory-merge --main onboarding; a conflict goes to a builder", () => {
  const text = reference("onboarding.md");
  says(text, "onboarding.md", [
    "`factory-merge --main onboarding`",
    "A conflict, in `CLAUDE.md` or elsewhere, writes nothing",
    "`--base work/onboarding`",
    "to copy byte for byte",
    "its branch merges by `factory-merge <run-id>`",
    "commit `docs: conventions` after the merge",
  ]);
  assert.equal(text.includes("A conflict in any other file goes to the owner."), false);
  const moved = section(text, "3. **It moved.**", "4. **Fast-forward the main branch,**");
  const bring = section(moved, "- **Bring it in,**", "\n     - **No conflict:**");
  says(bring, "the bring-in", [
    "It refuses `not-on-main` when the main checkout isn't on the main branch: tell the owner, who switches it back, then run it again.",
    "A `bad-config` that says `main-branch` names a factory branch means it names a `factory/`, `spike/` or `work/` branch, which is never the main branch: the owner's to fix, and nothing lands until it is.",
  ]);
  const compare = section(moved, "**Then, by either route, both documents are checked against the approved drafts,**", "**Then the names.**");
  says(compare, "step 3's compare", [
    "Each is compared with its own approved version, the last one `STATUS.md` marks `promoted` for that document",
    "git diff --no-index --quiet proposals/onboarding/conventions-v<k>.md <integration>/CLAUDE.md",
    "git diff --no-index --quiet proposals/onboarding/current-system-v<m>.md <integration>/<promote.design-dir>/current-system.md",
    "A path that is a link, or reached through one, is not repaired: it goes to the owner, and nothing lands.",
    "`test -L`",
    "then `factory-guard <base>..work/onboarding` again",
    "Then both compares run again, each as its own command, and the work goes on only at exit 0 for both; otherwise it goes to the owner.",
    "Anything else: read the error, and decide nothing.",
    "A missing file, a draft or the file in the integration worktree, is one of these: it exits 1 too, but prints `error: Could not access …`.",
    // Security m7: the control sentences, and the repeat compare reading only what is committed.
    "Exit 0 from each, read alone: go on.",
    "Exit 1 with nothing printed: that file differs, and is repaired.",
    "Otherwise the file is made its approved version, copied byte for byte, by a commit after the merge",
    "The compares read the integration worktree's files, but only the commit lands, so `git -C <integration> --git-dir=<integration-gitdir> --work-tree=<integration> -c core.hooksPath=<hooks> status --porcelain --untracked-files=all` must then print nothing: anything printed means the repair isn't all committed, and it goes to the owner.",
  ]);
  assert.equal(compare.includes("-v<n>.md"), false, "one <n> still stands for both documents' versions");
  says(compare, "step 3's compare", [
    "Run each compare as its own command and read its exit alone: in one call the shell keeps only the last exit, and `--quiet` prints nothing for a difference.",
  ]);
  for (const block of compare.split(/^\s*```.*$/m).filter((_, i) => i % 2 === 1)) {
    assert.ok((block.match(/git diff --no-index/g) ?? []).length <= 1, "one fence holds both compares");
  }
  const names = section(moved, "**Then the names.**", "- **The baseline again,**");
  says(names, "step 3's names check", [
    "git -C <repo> diff --name-only --no-renames --ignore-submodules=none <main-branch> work/onboarding",
    "with `--ignore-submodules=none` a submodule's changed pointer is listed even where `.gitmodules` sets it `ignore = all`",
    "must list only `CLAUDE.md` and `<promote.design-dir>/current-system.md`",
    "Any other name: nothing lands, and it goes to the owner",
    "a builder's resolution never lands unchecked",
    "Anything else: read the error, and decide nothing.",
  ]);
});

test("onboarding.md: a re-survey's slug takes a letter, never a hyphen, since a slug is never reused", () => {
  const text = section(reference("onboarding.md"), "## A re-survey");
  says(text, "the re-survey", ["`resurvey<yyyymmdd>`", "`resurvey<yyyymmdd>b`", "then `c`", "`slug-used`"]);
  assert.equal(/resurvey(<yyyymmdd>|\d{8})-/.test(text), false, "a re-survey slug has a hyphen");
});

test("guard-hits.md: at a task's merge, factory-merge's guard-hit, listed by factory-guard", () => {
  const bullet = reference("guard-hits.md").split("\n").find((l) => l.startsWith("- **At a task's merge:**"));
  assert.ok(bullet !== undefined, "guard-hits.md has no bullet at a task's merge");
  says(bullet, "the bullet", ["`factory-merge <run-id>`'s `guard-hit`", "`factory-guard work/<slug>..factory/<run-id>` lists them", "merged the same way"]);
});

test("changing-course.md: the promoted plan is checked by task --work's drift check", () => {
  const text = section(reference("changing-course.md"), "5. **The plan,**", "6. **From then on,**");
  says(text, "step 5", [
    "factory-plan check proposals/<slug>/plan-v<n>.md",
    "factory-plan task --work <slug> <n> --out",
    "`plan-drift`",
    "`<promote.plan-dir>/<slug>.md`",
  ]);
  assert.equal(text.includes("factory-plan check <integration>/docs/plans/<slug>.md"), false);
});

test("ledger.md: a wave's two entries, and line base in the entry that starts a task's line", () => {
  says(reference("ledger.md"), "ledger.md", [
    "## 2026-12-02 10:05 — M2: wave 1 started\n- run: none\n" +
      "- result: base 9f8e7d6c5b4a39281706f5e4d3c2b1a098765432 on work/unitconv; tasks 5, 6, 8 (graph --work, merged 1-4); " +
      "parallel.builders 2 (profile), parallel.checks 3 (defaults)\n- next: builders of T5 and T6; T8 when a slot frees",
    "## 2026-12-02 12:40 — M2: wave 1 closed\n- run: none\n" +
      "- result: merged T5 (3a4b5c6; suite r0062 passed), T6 (1a2b3c4; suite r0063 passed), T8 (r0064 @ 8e9f0a1; suite r0067 passed, quiet); " +
      "head 6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a\n- next: wave 2: task 7",
    "`line base <sha>`",
  ]);
});

test("briefs.md: the S31 line, the rebuild's cherry-pick, flaky tests on a shared machine, and the task base", () => {
  const builder = section(reference("briefs.md"), "## The builder", "## The task reviewer");
  says(builder, "the builder's brief", [
    "Never read, fetch or merge another task's `factory/*` or `spike/*` branch, other than the commits this brief names, and never copy from one.",
    "is refused at its merge",
    "`<task base>..<old head>`",
    "cherry-pick",
    "report it, not fix it",
    "`Flaky`",
  ]);
  const text = section(builder, "2. **The task's full text,**", "3. **The interfaces");
  says(text, "the builder's task text", [
    "from the approved plan, `proposals/<slug>/plan-v<n>.md` in this folder, in both modes, never from the work branch's copy",
    "factory-plan check proposals/<slug>/plan-v<n>.md\n",
    "factory-plan task --work <slug> <n> --out briefs/<milestone>-T<n>-task.md\n",
    "`plan-drift`",
    "`<promote.plan-dir>/<slug>.md`",
    // Security m7: the control sentences.
    "That is a finding, never a reason to read the copy",
    "Any other refusal: read its message, and start no run of the task until it is settled.",
  ]);
  assert.equal(text.includes("<integration>/docs/plans/"), false, "briefs.md still takes the task from the work branch's copy");
  const env = section(builder, "### Dependencies and the environment");
  says(env, "the builder's dependencies and environment", [
    "1. **Each clone installs its own.** Every run's clone, and every parallel clone or worktree, installs its own dependencies, with the project's own install command (lifecycle scripts off where the toolchain allows). A dependency folder (`node_modules`, a virtualenv, `vendor`) is never linked or shared between clones, and never points outside its clone.",
    "2. **Why:** a link out of the clone is untracked in git, because an ignore rule ending in a slash (`node_modules/`) matches folders, not links, so every dirty-tree check fails. And under the worker sandbox a lookup that leaves the clone fails (`EPERM`) while a real install passes, so the same tests fail only in the linked clone.",
    "3. **When the environment fails, the builder stops** and reports `NEEDS_CONTEXT` with the failure. It never patches production code, `.gitignore`, lockfiles or any file outside its task's Files list to get round it.",
    "4. **A task is verified in its own clone,** with its own install and with every `GIT_*` variable unset: some tools put them into the shell, and they break tests that drive git.",
    "Never put that `GIT_*` clause into a worker's brief",
    "Every builder's brief, in both modes, says points 1 and 3 in your words",
  ]);
  const reviewer = section(reference("briefs.md"), "## The task reviewer", "## The milestone checks");
  says(reviewer, "the task reviewer's brief", [
    "the task base",
    "every file the diff changes outside the task's Files list",
    "any environment workaround a finding",
    "even when every test passes because of it",
    "reports that and stops: it never reviews blind.",
    "is never a pass",
    "never accepted because the tests pass",
    "5. **The plan file's path:** `<promote.plan-dir>/<slug>.md`, with the work's folder and slug filled in",
  ]);
  says(reference("briefs.md"), "briefs.md's modes table", ["the task reviewer's also the task and the plan file's path, as its first brief gave them"]);
});

test("learning.md: the owner's parallel settings, a shared-files entry, and commits: true needing kind: builder", () => {
  const text = reference("learning.md");
  const always = section(text, "**Always the owner", "**Small changes follow");
  says(always, "Always the owner", ["**`parallel.mode` set to `auto`,** which the owner sets in their profile", "**Removing a `parallel.shared-files` entry"]);
  const small = section(text, "**Small changes follow", "**Taking a change to the owner:**");
  says(small, "Small changes", ["adding a `parallel.shared-files` entry", "no run live"]);
  says(section(text, "## Custom roles"), "Custom roles", ["`commits: true` needs `kind: builder` (`bad-role`)"]);
});

test("design-phase.md: a slug is never reused nor software, and the plan's form names the dependency refusals", () => {
  const text = reference("design-phase.md");
  const name = text.split("\n").find((l) => l.startsWith("- **Name the work**"));
  assert.ok(name !== undefined);
  says(name, "Name the work", ["never reused", "`factory-metrics --work <slug>`", "`slug-used`", "never `software`", "`Factory-Merge`"]);
  const form = section(text, "**The plan's form.**", "2. **The review.**");
  says(form, "the plan's form", [
    "`dependency-forward`",
    "`dependency-missing`",
    "`dependency-unreadable`",
    "`factory-plan graph <plan>`",
    "`no-depends`, `not-a-path`, `bare-name` and `unreadable-interfaces`",
  ]);
});

test("roles/task-reviewer.md: a change outside the Files list or to the plan is a finding, as is an environment workaround", () => {
  says(readRepo("roles/task-reviewer.md"), "task-reviewer.md", [
    "Every file the diff changes outside the task's Files list is a finding, and so is any change to the plan file, `<promote.plan-dir>/<slug>.md`, whose path your brief gives.",
    "Part 1's Outside the task and Environment workarounds rules hold for the fix diff: every file it changes outside the task's Files list, any change to the plan file, and any environment workaround is a finding.",
    "A change outside the list may be right; the finding makes it a decision rather than a silence.",
    "Any environment workaround is a finding",
    "even when every test passes because of it",
    "If you can't read the brief, the builder's report or the diff, report that and stop: never review blind.",
  ]);
});

test("README: a raw git merge asks, factory-merge doesn't, and factory-branch refuses slug-used", () => {
  const text = readRepo("README.md");
  says(text, "README", [
    "a raw `git merge`, which the coordinator never runs: never answer its prompt with don't ask again, which writes an allow rule into `.claude/settings.local.json`",
    "every merge onto a work branch by `factory-merge`",
    "(`slug-used`)",
  ]);
  const bullet = text.split("\n").find((l) => l.startsWith("- `factory-merge` "));
  assert.ok(bullet !== undefined);
  says(bullet, "factory-merge's bullet", ["takes a run id, or `--main <slug>`", "(`unrecorded-merge`) unless it adopts the run's merge"]);
});
