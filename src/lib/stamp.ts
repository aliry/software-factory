/** `d` in local time as the ledger's and the waivers' headings take it: `YYYY-MM-DD HH:MM`. */
export function localStamp(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
