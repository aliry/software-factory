import type { Writable } from "node:stream";
import type { FactoryError } from "../lib/errors.ts";
import { writeStatus } from "./status.ts";
import type { RunRecord, RunState } from "./status.ts";

export type EndState = Exclude<RunState, "running">;

const EXIT: Readonly<Record<EndState, number>> = {
  done: 0,
  failed: 1,
  "stopped-limit": 3,
  stopped: 4,
};

/** One run's record from its claimed id on: `run.json` and `status`, and what the run prints. */
export class RunRecorder {
  rec: RunRecord;
  readonly #runDir: string;
  readonly #started: Date;
  readonly #stdout: Writable;
  readonly #stderr: Writable;

  constructor(runDir: string, rec: RunRecord, io: { stdout: Writable; stderr: Writable }) {
    this.rec = rec;
    this.#runDir = runDir;
    this.#started = new Date(rec.startedAt);
    this.#stdout = io.stdout;
    this.#stderr = io.stderr;
  }

  /** Writes the record as it stands. */
  write(): void {
    writeStatus(this.#runDir, this.rec);
  }

  warn(e: FactoryError): void {
    this.#stderr.write(`factory-run: ${this.rec.id}: ${e.code}: ${e.message}\n`);
  }

  /** Writes the final record, and returns the exit code. */
  finish(fields: Partial<RunRecord> & { state: EndState }, exitCode = EXIT[fields.state]): number {
    const ended = new Date();
    this.rec = { workerStatus: "missing", ...this.rec, ...fields, endedAt: ended.toISOString() };
    this.rec.durationMs = ended.getTime() - this.#started.getTime();
    this.rec.exitCode = exitCode;
    this.write();
    return exitCode;
  }

  /** Prints the last line, and returns `exitCode`. */
  summary(exitCode: number): number {
    const { id, state } = this.rec;
    const worker = this.rec.workerStatus ?? "missing";
    this.#stdout.write(`run ${id}: ${state}, worker ${worker}, report runs/${id}/report.md\n`);
    return exitCode;
  }
}
