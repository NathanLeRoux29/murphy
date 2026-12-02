import type { Db } from '../src/db/client.js';
import type { ToolContext } from '../src/tools/registry.js';
import { ReplySources } from '../src/tools/sources.js';

/**
 * The context of a tool run in the tools' own tests: a database they never touch, a signal that
 * never aborts and fresh sources, each replaceable. A new one per call: no test shares sources.
 */
export function toolContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    db: {} as Db,
    signal: new AbortController().signal,
    sources: new ReplySources(),
    ...overrides,
  };
}
