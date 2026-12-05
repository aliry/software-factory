import { join } from "node:path";
import type { Layout } from "./paths.ts";

/*
 * The owner's folders outside every workspace (spec 5.2, 5.3.1, 5.4 point 6): made at init and by
 * 0003, denied to the coordinator's edit tools as folders and as contents, and read through
 * `src/lib/no-link.ts`, which refuses a link.
 */

/** `<config>/waivers`: every project's waivers. */
export function waiversRoot(l: Pick<Layout, "configRoot">): string {
  return join(l.configRoot, "waivers");
}

/** `<config>/waivers/<project>`: one file per work, `<slug>.md`. */
export function waiversDir(l: Pick<Layout, "configRoot">, project: string): string {
  return join(waiversRoot(l), project);
}

/** `<config>/memory`: the owner's shared store's folder, its lock beside the store. */
export function sharedMemoryDir(l: Pick<Layout, "configRoot">): string {
  return join(l.configRoot, "memory");
}

/** `<config>/memory/memory.md`: the owner's shared store. */
export function sharedMemoryFile(l: Pick<Layout, "configRoot">): string {
  return join(sharedMemoryDir(l), "memory.md");
}

/** `<config>/gate`: the owner gate's tokens. */
export function gateDir(l: Pick<Layout, "configRoot">): string {
  return join(l.configRoot, "gate");
}
