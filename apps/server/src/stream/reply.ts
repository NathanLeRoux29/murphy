import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { INTERNAL_MESSAGE } from '../errors.js';
import { LlmError, type LlmClient } from '../llm/client.js';
import { selectHistory } from '../llm/history.js';
import type { SseStream } from './sse.js';

/**
 * The replies being generated, one at most per conversation. The entry is the
 * lock: it stays until the reply calls `finish`, even once aborted.
 */
export class ActiveReplies {
  readonly #controllers = new Map<string, AbortController>();

  /** Takes the lock; `undefined` when a reply is already in progress. */
  start(conversationId: string): AbortController | undefined {
    if (this.#controllers.has(conversationId)) return undefined;
    const controller = new AbortController();
    this.#controllers.set(conversationId, controller);
    return controller;
  }

  /**
   * Releases the lock, only if it is still the one `controller` holds: a reply
   * finishing late never frees the lock of a newer one.
   */
  finish(conversationId: string, controller: AbortController): void {
    if (this.#controllers.get(conversationId) === controller) {
      this.#controllers.delete(conversationId);
    }
  }

  abort(conversationId: string): void {
    this.#controllers.get(conversationId)?.abort();
  }

  abortAll(): void {
    for (const controller of this.#controllers.values()) controller.abort();
  }
}

export interface ReplyContext {
  db: Db;
  llm: LlmClient;
  activeReplies: ActiveReplies;
  /** The lock taken with `activeReplies.start(conversationId)`. */
  controller: AbortController;
  /** Already open: from here on, only this function answers the client. */
  stream: SseStream;
  log: Pick<FastifyBaseLogger, 'info' | 'error'>;
  conversationId: string;
  userMessageId: string;
  /** The row to fill, created or reused by the caller. */
  assistantMessageId: string;
}

type ReplyOutcome = 'complete' | 'interrupted' | 'error';

/**
 * Generates the reply to the conversation and streams it: `start`, one `delta`
 * per piece of text, then `done`. Shared by a new message and a retry.
 *
 * Never throws. The stream is already hijacked, so Fastify's error handler can
 * no longer answer: whatever happens, this function closes the stream, aborts
 * the model call and releases the lock.
 */
export async function streamAssistantReply(context: ReplyContext): Promise<void> {
  const { db, llm, activeReplies, controller, stream, conversationId, assistantMessageId } =
    context;
  const startedAt = performance.now();
  let text = '';
  let outcome: ReplyOutcome = 'error';
  let unexpected: { error: unknown } | undefined;
  try {
    stream.onClientClose(() => {
      controller.abort();
    });
    stream.send({ type: 'start', userMessageId: context.userMessageId, assistantMessageId });
    const messages = selectHistory(db.messages.list(conversationId), undefined, assistantMessageId);
    for await (const chunk of llm.streamChat({ messages, signal: controller.signal })) {
      if (chunk.type === 'text') {
        text += chunk.text;
        stream.send({ type: 'delta', text: chunk.text });
      }
    }
    db.messages.update(assistantMessageId, { content: text, status: 'complete' });
    stream.send({ type: 'done', messageId: assistantMessageId });
    outcome = 'complete';
  } catch (error) {
    // An `LlmError` carries nothing worth logging; anything else is a bug.
    // The first unexpected error is the one logged: later ones are its consequences.
    if (!(error instanceof LlmError)) unexpected = { error };
    // The client left, the conversation was deleted or the server is closing.
    const listening = !controller.signal.aborted;
    if (!listening) outcome = 'interrupted';
    // Saved first: sending the event may fail too, and must not lose the text.
    try {
      // Without a row (conversation deleted meanwhile), this changes nothing.
      db.messages.update(assistantMessageId, { content: text, status: 'interrupted' });
    } catch (saveError) {
      unexpected ??= { error: saveError };
    }
    // Nobody is listening once aborted: no event is sent.
    if (listening) {
      try {
        stream.send({ type: 'error', code: 'internal', message: INTERNAL_MESSAGE });
      } catch (sendError) {
        unexpected ??= { error: sendError };
      }
    }
  } finally {
    controller.abort();
    activeReplies.finish(conversationId, controller);
    stream.close();
    // One line per stream, never the text.
    const fields = {
      conversationId,
      outcome,
      durationMs: Math.round(performance.now() - startedAt),
    };
    if (unexpected === undefined) context.log.info(fields, 'reply stream ended');
    else context.log.error({ ...fields, err: unexpected.error }, 'reply stream failed');
  }
}
