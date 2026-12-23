import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

import { createNotesServer, createNotesState } from './notes.ts';

export interface StdioOptions {
  /** The variable without which the server stops at once. */
  failWithout?: string;
  /** How many tool calls the server answers before it stops. */
  crashAfter?: number;
}

/** The options of the binary, or `null` for an unknown or incomplete one. */
export function parseArgs(args: readonly string[]): StdioOptions | null {
  const options: StdioOptions = {};
  for (let index = 0; index < args.length; index += 2) {
    const value = args[index + 1];
    if (value === undefined) return null;
    if (args[index] === '--fail-without') options.failWithout = value;
    else if (args[index] === '--crash-after' && /^\d+$/.test(value)) {
      options.crashAfter = Number(value);
    } else return null;
  }
  return options;
}

/**
 * Serves « Notes de test » on the standard streams; `crash` runs once `crashAfter` calls were
 * answered (the answer of the last one is written first).
 */
export async function serveNotesStdio(options: StdioOptions, crash: () => void): Promise<void> {
  const state = createNotesState();
  const server = createNotesServer(state, () => {
    if (options.crashAfter !== undefined && state.calls >= options.crashAfter) {
      // After the answer is written: the transport writes it once the handler has returned.
      setImmediate(crash);
    }
  });
  await server.connect(new StdioServerTransport());
}
