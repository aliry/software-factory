import { formatEvent } from "../../src/memory/store.ts";

/** An event's block as the tools write it (`formatEvent`), after the blank line that parts it from the one before. */
export function eventBlock(id: string, event: "add" | "verify" | "retire", date: string, fields: Record<string, string>, body = ""): string {
  return `\n${formatEvent({ id, event, date, fields: new Map(Object.entries(fields)), body })}`;
}
