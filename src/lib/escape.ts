/** `s` quoted, every character but printable ASCII escaped (`\n`, `\u202e`): a name the worker chose is never printed raw. */
export function escaped(s: string): string {
  return JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * `s` with its control characters (C0, DEL, C1, the line and paragraph separators, and the bidi
 * controls U+061C, U+200E, U+200F, U+202A–U+202E and U+2066–U+2069) escaped (`\n`, `\u0085`,
 * `\u202e`), and nothing else changed: text a worker chose can never start a line of its own, or
 * reorder one.
 */
export function escapeControls(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) =>
    c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
