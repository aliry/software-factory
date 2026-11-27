/**
 * `s` as one shell word: as it is when it holds only characters no shell treats specially, else
 * single-quoted, each `'` in it written `'\''`.
 */
export const shellWord = (s: string): string =>
  /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
