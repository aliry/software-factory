import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { Writable } from "node:stream";
import type { FactoryError } from "../lib/errors.ts";
import { statusLine, writeStatus } from "./status.ts";
import type { RunRecord, RunState } from "./status.ts";

export type EndState = Exclude<RunState, "running">;

const EXIT: Readonly<Record<EndState, number>> = {
  done: 0,
  failed: 1,
  "stopped-limit": 3,
  stopped: 4,
};

/**
 * One run's record from its claimed id on: `run.json` and `status`, and what the run prints. Once
 * the run holds its places, a failure's message may carry text a worker chose (git's error about
 * a config value it set, or a file name in a base commit an earlier worker made), so it goes to
 * `runs/<id>/failure.log` only, and stderr gets its code.
 */
export class RunRecorder {
  rec: RunRecord;
  readonly #runDir: string;
  readonly #started: Date;
  readonly #stdout: Writable;
  readonly #stderr: Writable;
  #detailsToLog = false;
  #exitCode: number | undefined;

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

  /** From now on, failures' messages go to `failure.log`, and stderr gets their codes. */
  detailsToLog(): void {
    this.#detailsToLog = true;
  }

  /** A line on stderr about the run: ids, codes and counts only. */
  note(text: string): void {
    this.#stderr.write(`factory-run: ${this.rec.id}: ${text}\n`);
  }

  /**
   * A failure's line: on stderr, or in `failure.log` once details go there. Its message's control
   * characters (C0, DEL, C1, the line and paragraph separators) are escaped (`\n`, `\u0085`), so
   * text a worker chose can never start a line of its own.
   */
  warn(e: FactoryError): void {
    const message = e.message.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) =>
      c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    if (!this.#detailsToLog) return this.note(`${e.code}: ${message}`);
    const log = `runs/${this.rec.id}/failure.log`;
    try {
      appendFileSync(join(this.#runDir, "failure.log"), `${e.code}: ${message}\n`);
      this.note(`${e.code} (details in ${log})`);
    } catch {
      this.note(`${e.code} (details not written: ${log} can't be written)`);
    }
  }

  /** True once `end` has run. */
  get ended(): boolean {
    return this.#exitCode !== undefined;
  }

  /**
   * Writes the final record, prints the last line, and returns the exit code. A record that can't
   * be written is said on stderr, with its status line, and the run still ends with its code.
   */
  end(fields: Partial<RunRecord> & { state: EndState }, exitCode = EXIT[fields.state]): number {
    if (this.#exitCode !== undefined) return this.#exitCode;
    this.#exitCode = exitCode;
    const ended = new Date();
    this.rec = { workerStatus: "missing", ...this.rec, ...fields, endedAt: ended.toISOString() };
    this.rec.durationMs = ended.getTime() - this.#started.getTime();
    this.rec.exitCode = exitCode;
    try {
      this.write();
    } catch (e) {
      const errno = (e as NodeJS.ErrnoException).code ?? "error";
      this.note(`status-unwritten: run.json and status can't be written (${errno}): ${statusLine(this.rec).trim()}`);
    }
    const { id, state, workerStatus = "missing" } = this.rec;
    this.#stdout.write(`run ${id}: ${state}, worker ${workerStatus}, report runs/${id}/report.md\n`);
    return exitCode;
  }
}
