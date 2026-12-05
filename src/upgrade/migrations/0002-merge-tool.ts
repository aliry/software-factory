import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { coordinatorRules, coveringMergeRules, pinnedIntegrationGit, swapRules } from "../../init/permissions.ts";
import type { CoordinatorPaths } from "../../init/permissions.ts";
import { escapeControls } from "../../lib/escape.ts";
import { writeAtomic } from "../../run/status.ts";
import type { Change, Migration, UpgradeContext } from "../migration.ts";
import { coordinatorPaths, inFlightLine, mainBranchOf, productRepo, projectName, workBranches } from "../product.ts";
import type { WorkBranch } from "../product.ts";

/*
 * 0002 brings a workspace made by 0.3.0 (or by 0.2.0) to 0.4.0's permission rule (spec 6.4, "The
 * permission rule", call 23): `factory-merge`'s rule in, the integration worktree's raw `merge` rule
 * out, every other rule, the owner's among them, kept in its order. It waits for no work in flight
 * (call 24): a work begun under 0.3.0 has merges with no records. It never writes into the product
 * repo, and reads it only to list the work branches.
 */

const SETTINGS = ".claude/settings.json";
const LOCAL = ".claude/settings.local.json";
const WHO = "0002";
/** The release a work in flight lands under: the one before 0002's. */
const BEFORE = "0.3.0";

/** The file's text, or undefined when there is none. */
function textOf(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/** The coordinator's paths for the workspace's product repo and project, found as 0001 finds them (R144). */
function pathsOf(u: UpgradeContext): CoordinatorPaths {
  return coordinatorPaths(u, productRepo(u).repo, projectName(u).project);
}

/**
 * The rule `coordinatorRules` built in 0.3.0 for a raw merge in the integration worktree, which 0002
 * removes however its paths are spelled, so long as they name the same folders (`swapRules`):
 * `factory-init` wrote them from the repo's path as typed, which on a case-insensitive volume can
 * differ in case from the recorded one.
 */
function rawMergeRule(p: CoordinatorPaths): string {
  return `Bash(${pinnedIntegrationGit(p)} merge:*)`;
}

const MERGE_TOOL_RULE = "Bash(factory-merge:*)";

/**
 * The workspace's settings with 0.3.0's raw merge rule taken out, matched whole, its paths as the
 * file system spells them, never by prefix, and `factory-merge`'s put in where a new workspace has
 * it (`swapRules`). A missing file reads as `{}`; one that isn't JSON is refused
 * `settings-unreadable` (65), in 0001's words.
 */
function settingsPlan(u: UpgradeContext, p: CoordinatorPaths): { settings: Record<string, unknown>; changed: boolean } {
  const existing = textOf(join(u.workspace, SETTINGS)) ?? "{}";
  return swapRules(existing, [rawMergeRule(p)], [MERGE_TOOL_RULE], coordinatorRules(p));
}

/** Each `work/*` branch of the product repo with commits the main branch lacks (call 24; `workBranches`, shared with 0003). */
function unlandedWork(u: UpgradeContext): WorkBranch[] {
  return workBranches(u, WHO).filter((w) => w.ahead > 0);
}

/** What `file` allows that lets a raw merge through, said as an owner note per rule. */
function coveringNotes(file: string, rules: readonly string[]): string[] {
  return rules.map(
    (rule) =>
      `${file} allows ${rule}, which lets a raw git merge through without asking: 0002 leaves it, since it is ` +
      "yours; while it stays, a raw merge doesn't ask, and the check of the work branch's merges reports it " +
      "(unrecorded-merge)",
  );
}

const migration: Migration = {
  id: "0002-merge-tool",
  introducedIn: "0.4.0",
  summary: "factory-merge's rule in, the integration worktree's raw merge rule out",
  notes: [
    "factory-merge now makes every merge in the integration worktree: the coordinator's rule for a raw git merge " +
      "there is removed, so a raw merge asks, and in an unattended session it waits for the owner's answer",
    "your user settings (~/.claude/settings.json) aren't read: an allow rule there that covers git merge " +
      "(Bash(git:*), say) still lets a raw merge through without asking",
  ],
  templates: [],

  blockedByWork(u) {
    const inFlight = unlandedWork(u).filter((w) => !w.stopped);
    if (inFlight.length === 0) return [];
    const main = escapeControls(mainBranchOf(u, WHO));
    return inFlight.map((w) => inFlightLine(w, main, BEFORE));
  },

  check(u) {
    const changes: Change[] = [];
    if (settingsPlan(u, pathsOf(u)).changed) changes.push({ how: "merge", path: SETTINGS });
    return changes;
  },

  ownerNotes(u) {
    const p = pathsOf(u);
    const notes = coveringNotes(SETTINGS, coveringMergeRules(settingsPlan(u, p).settings, p));
    const local = textOf(join(u.workspace, LOCAL));
    if (local !== undefined) {
      let value: unknown;
      try {
        value = JSON.parse(local);
      } catch {
        notes.push(`${LOCAL} isn't JSON, so 0002 can't tell whether it allows a raw git merge: check it by hand`);
      }
      notes.push(...coveringNotes(LOCAL, coveringMergeRules(value, p)));
    }
    const main = escapeControls(mainBranchOf(u, WHO));
    for (const w of unlandedWork(u).filter((x) => x.stopped)) {
      notes.push(
        `${w.ref.slice("refs/heads/".length)} is marked stopped but still has ${w.ahead} commit(s) ${main} lacks: ` +
          "its merges made before 0.4.0 have no records, so it lands only after each of them is adopted (factory-merge)",
      );
    }
    return notes;
  },

  repoNotes() {
    return [];
  },

  apply(u) {
    const planned = settingsPlan(u, pathsOf(u));
    if (planned.changed) {
      const file = join(u.workspace, SETTINGS);
      mkdirSync(dirname(file), { recursive: true });
      writeAtomic(file, `${JSON.stringify(planned.settings, null, 2)}\n`);
    }
    return [];
  },
};

export default migration;
