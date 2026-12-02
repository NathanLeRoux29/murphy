import type { Db } from '../src/db/client.js';
import type { ToolContext } from '../src/tools/registry.js';
import { ReplySources } from '../src/tools/sources.js';

/** The conversation of `toolContext`: one that no database holds. */
const TOOL_CONVERSATION_ID = '3d8e9a52-6b1f-4c07-8e2a-9f5d1c7b4a60';

/**
 * The context of a tool run in the tools' own tests: a database they never touch, a conversation
 * it does not hold, a signal that never aborts and fresh sources, each replaceable. A new one per
 * call: no test shares sources.
 */
export function toolContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    db: {} as Db,
    conversationId: TOOL_CONVERSATION_ID,
    signal: new AbortController().signal,
    sources: new ReplySources(),
    ...overrides,
  };
}
