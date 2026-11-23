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
