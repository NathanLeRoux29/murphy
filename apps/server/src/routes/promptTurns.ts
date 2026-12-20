import type { Message } from '@murphy/shared';
import type { Db } from '../db/client.js';
import type { PreviousReply } from '../stream/reply.js';

/**
 * Where an instruction of the server (#333) stands in a conversation: never answered (`new`), its
 * reply the last message and not complete (`regenerate`, in place), or answered already, whatever
 * came after (`answered`). The same instruction is never answered twice in a conversation.
 */
export type PromptTurnState =
  | { kind: 'new' }
  | { kind: 'regenerate'; reply: Message & { status: PreviousReply['status'] } }
  | { kind: 'answered' };

export function promptTurnState(db: Db, conversationId: string, prompt: string): PromptTurnState {
  const last = db.messages.last(conversationId);
  const prompts = db.messages.prompts(conversationId);
  if (last?.role === 'assistant' && last.status !== 'complete' && prompts.get(last.id) === prompt) {
    return { kind: 'regenerate', reply: { ...last, status: last.status } };
  }
  return [...prompts.values()].includes(prompt) ? { kind: 'answered' } : { kind: 'new' };
}
