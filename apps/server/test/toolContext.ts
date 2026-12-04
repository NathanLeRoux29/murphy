import type { Db } from '../src/db/client.js';
import { ReplyMemory } from '../src/memory/replyMemory.js';
import type { ToolContext } from '../src/tools/registry.js';
import { ReplySources } from '../src/tools/sources.js';

/** The conversation of `toolContext`: one that no database holds. */
const TOOL_CONVERSATION_ID = '3d8e9a52-6b1f-4c07-8e2a-9f5d1c7b4a60';

/** The reply of `toolContext`'s memory card: one that no database holds. */
const TOOL_MESSAGE_ID = '5a7c9e1b-3d4f-4a6b-8c0d-2e4f6a8b0c1d';

/**
 * The context of a tool run in the tools' own tests: a database they never touch, a conversation
 * it does not hold, a signal that never aborts, fresh sources, an empty memory card whose events
 * go nowhere and actions of a reply no database holds, passed on nowhere, each replaceable. A new
 * one per call, with fresh sources and a fresh memory card: no test shares either.
 */
export function toolContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    db: {} as Db,
    conversationId: TOOL_CONVERSATION_ID,
    signal: new AbortController().signal,
    sources: new ReplySources(),
    memory: new ReplyMemory({ messageId: TOOL_MESSAGE_ID, facts: [], emit: () => undefined }),
    actions: {
      messageId: TOOL_MESSAGE_ID,
      proposed: () => undefined,
      client: {},
      previousTools: [],
      toolsUsed: () => [],
    },
    ...overrides,
  };
}
