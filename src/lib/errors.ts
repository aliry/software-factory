/** An expected failure: a code for scripts and tests, a message for people, and the exit code a CLI uses. */
export class FactoryError extends Error {
  code: string;
  exitCode: number;

  constructor(code: string, message: string, exitCode = 1) {
    super(message);
    this.name = "FactoryError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

/** `e` as a FactoryError: itself, or an `internal-error` carrying its message. */
export function toFactoryError(e: unknown): FactoryError {
  if (e instanceof FactoryError) return e;
  return new FactoryError("internal-error", e instanceof Error ? e.message : String(e));
}
