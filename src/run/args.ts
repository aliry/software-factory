import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { FactoryError } from "../lib/errors.ts";
import { EFFORTS } from "../config/resolve.ts";
import type { Effort } from "../config/resolve.ts";

export const USAGE = [
  "usage: factory-run <role> --brief <file> --base <commit-ish> [--run rNNNN] [--input <path>]… [--model M --effort E]",
  "            [--milestone <id>] [--workspace <dir>] [--keep] [--spike] [--dry-run] [--simulate-limit-after <s>]",
].join("\n");

export interface RunArgs {
  role: string;
  /** Absolute. */
  brief: string;
  base: string;
  /** A neutral id the coordinator asks for (R8); otherwise the runner allocates one. */
  run?: string;
  /** Absolute, in the order given. */
  inputs: string[];
  model?: string;
  effort?: Effort;
  /** Absolute; the current folder when not given. */
  workspace: string;
  milestone?: string;
  keep: boolean;
  spike: boolean;
  dryRun: boolean;
  /** Seconds (R23, trials only). */
  simulateLimitAfter?: number;
}

/** R8: run ids are neutral, `r` and at least four digits. */
export const RUN_ID_FORM = /^r\d{4,}$/;
/** A role name, which names a file in `roles/`: never a path, and never a `_` file. */
export const ROLE_NAME = /^[a-z][a-z0-9-]*$/;
/**
 * A milestone id, which may name a folder (`reviews/<milestone>/`): an alphanumeric first (so never
 * `.`, `..` or an option-like `-x`), then letters, digits, `.`, `_` and `-`, 40 characters at most.
 * Never `design` or `final`, in any case: `reviews/design/` and `reviews/final/` hold the reviews
 * that have no milestone. Shared by `factory-run` and `factory-metrics`.
 */
export const MILESTONE_ID = /^(?!(?:design|final)$)[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/i;

function isEffort(s: string): s is Effort {
  return EFFORTS.some((e) => e === s);
}

function usage(message: string): FactoryError {
  return new FactoryError("usage", message, 64);
}

/** Parses `factory-run`'s arguments, with paths made absolute against `cwd`. Throws `usage` (exit 64). */
export function parseRunArgs(argv: string[], cwd: string): RunArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        brief: { type: "string" },
        base: { type: "string" },
        run: { type: "string" },
        input: { type: "string", multiple: true },
        model: { type: "string" },
        effort: { type: "string" },
        milestone: { type: "string" },
        workspace: { type: "string" },
        keep: { type: "boolean" },
        spike: { type: "boolean" },
        "dry-run": { type: "boolean" },
        "simulate-limit-after": { type: "string" },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (e) {
    throw usage(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  const [role, ...rest] = parsed.positionals;
  if (role === undefined) throw usage("no role");
  if (rest.length > 0) throw usage(`unexpected argument: ${rest[0]}`);
  if (!ROLE_NAME.test(role)) throw usage(`not a role name: ${role}`);
  if (!v.brief) throw usage("--brief is required");
  if (!v.base) throw usage("--base is required");
  if (v.run !== undefined && !RUN_ID_FORM.test(v.run)) throw usage(`--run must look like r0001: ${v.run}`);
  if (v.milestone !== undefined && !MILESTONE_ID.test(v.milestone)) throw usage(`not a milestone id: ${v.milestone}`);
  const effort = v.effort;
  if (effort !== undefined && !isEffort(effort)) {
    throw usage(`--effort must be one of ${EFFORTS.join("|")}: ${effort}`);
  }
  let simulateLimitAfter: number | undefined;
  if (v["simulate-limit-after"] !== undefined) {
    const raw = v["simulate-limit-after"];
    simulateLimitAfter = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    if (!(simulateLimitAfter > 0)) throw usage(`--simulate-limit-after takes seconds: ${raw}`);
  }
  return {
    role,
    brief: resolve(cwd, v.brief),
    base: v.base,
    run: v.run,
    inputs: (v.input ?? []).map((p) => resolve(cwd, p)),
    model: v.model,
    effort,
    workspace: resolve(cwd, v.workspace ?? "."),
    milestone: v.milestone,
    keep: v.keep ?? false,
    spike: v.spike ?? false,
    dryRun: v["dry-run"] ?? false,
    simulateLimitAfter,
  };
}
