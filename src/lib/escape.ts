/** `s` quoted, every character but printable ASCII escaped (`\n`, `\u202e`): a name the worker chose is never printed raw. */
export function escaped(s: string): string {
  return JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * `s` with its control characters (C0, DEL, C1, the line and paragraph separators) escaped (`\n`,
 * `\u0085`), and nothing else changed: text a worker chose can never start a line of its own.
 */
export function escapeControls(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) =>
    c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
