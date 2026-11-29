import type { Message } from '@murphy/shared';
import type { ChatMessage } from './client.js';

/**
 * Picks what the model receives from a conversation: the last `limit` non-empty
 * messages, without `excludeId` (the reply being generated), starting with a user message.
 */
export function selectHistory(
  messages: readonly Message[],
  limit = 50,
  excludeId?: string,
): ChatMessage[] {
  const usable = messages.filter((message) => message.id !== excludeId && message.content !== '');
  // Not `slice(-limit)`: `slice(-0)` would keep everything.
  const recent = usable.slice(Math.max(0, usable.length - limit));
  const firstUser = recent.findIndex((message) => message.role === 'user');
  if (firstUser === -1) return [];
  return recent.slice(firstUser).map(({ role, content }) => ({ role, content }));
}
