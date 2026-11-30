/*
 * The stand-in `copilot`'s own output (see `stand-in-impl.ts`). For now it handles no subcommand
 * and writes nothing around the shared work.
 */
import type { CliOutput } from "./stand-in.ts";

const copilot: CliOutput = {
  command: () => false,
  start: () => undefined,
  end: () => undefined,
};

export default copilot;
