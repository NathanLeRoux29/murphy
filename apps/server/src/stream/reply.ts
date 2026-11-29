import type { MessageStatus, StreamErrorCode } from '@murphy/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { INTERNAL_MESSAGE } from '../errors.js';
import { LlmError, type LlmClient } from '../llm/client.js';
import { selectHistory } from '../llm/history.js';
import type { SseStream } from './sse.js';

/** Why a reply was aborted before its end. */
type StopReason = 'client' | 'idle' | 'delete' | 'shutdown';

/** The value given to `AbortController.abort`: the model call fails the same way whatever the reason. */
interface ReplyAbort {
  readonly kind: StopReason;
}

function stopReply(controller: AbortController, kind: StopReason): void {
  // A no-op once aborted: the first reason stands.
  controller.abort({ kind } satisfies ReplyAbort);
}

/**
 * Why the reply was aborted; `undefined` while it runs. An abort without a known
 * reason is treated as the server stopping the reply.
 */
function stopReasonOf(signal: AbortSignal): StopReason | undefined {
  if (!signal.aborted) return undefined;
  const reason: unknown = signal.reason;
  const known = typeof reason === 'object' && reason !== null && 'kind' in reason;
  return known ? (reason as ReplyAbort).kind : 'shutdown';
}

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

  /** The conversation is being deleted. */
  abort(conversationId: string): void {
    const controller = this.#controllers.get(conversationId);
    if (controller !== undefined) stopReply(controller, 'delete');
  }

  /** The server is shutting down. */
  abortAll(): void {
    for (const controller of this.#controllers.values()) stopReply(controller, 'shutdown');
  }
}

/** The timer functions, injected so that tests can drive them or check they are all cleared. */
export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

type TimerHandle = ReturnType<typeof setTimeout>;

export const systemTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as TimerHandle);
  },
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => {
    clearInterval(handle as TimerHandle);
  },
};

/** Settings shared by every reply of the app. */
export interface ReplySettings {
  /** The model call is abandoned after this long without any chunk. */
  idleTimeoutMs: number;
  /** A `ping` keeps the connection alive at this interval while the stream is open. */
  pingIntervalMs: number;
  timers: Timers;
}

export interface ReplyContext extends ReplySettings {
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
  /**
   * What the row held before, when the reply regenerates it (retry): kept as it
   * was if the reply ends without any new text. Absent for a new row.
   */
  previous?: PreviousReply;
}

/** The content and status of a reply row before it is regenerated: only one that did not complete is. */
export interface PreviousReply {
  content: string;
  status: Exclude<MessageStatus, 'complete'>;
}

type FailureCode = Extract<
  StreamErrorCode,
  'llm_error' | 'llm_timeout' | 'interrupted' | 'internal'
>;

const FAILURE_MESSAGES: Record<FailureCode, string> = {
  llm_error: 'Murphy a rencontré un problème. Réessaie.',
  llm_timeout: 'Murphy ne répond pas. Réessaie.',
  interrupted: 'La réponse a été interrompue.',
  internal: INTERNAL_MESSAGE,
};

/**
 * `stopped`: the client left. `interrupted`: the server stopped the reply
 * (deletion, shutdown). `error:<code>`: the reply failed with that error event.
 */
type ReplyOutcome = 'complete' | 'stopped' | 'interrupted' | `error:${FailureCode}`;

/** How a reply that did not complete ends. */
interface Failure {
  /** What to save in the reply row; absent when the row stays exactly as it was. */
  row?: { status: 'interrupted' | 'error'; content: string };
  /** The error event to send; none when nobody is listening any more. */
  code?: FailureCode;
  outcome: ReplyOutcome;
}

/** Only visible text makes a reply: blanks alone count as nothing received. */
function hasText(text: string): boolean {
  return /\S/.test(text);
}

/**
 * The single place deciding what a reply that did not complete leaves in its
 * row. A regenerated reply that received no new text leaves its row untouched,
 * whatever the failure: a partial text is never lost to be replaced by nothing,
 * and the row is not even rewritten, so the conversation does not move in the
 * list. The event and the outcome stay those of the failure.
 */
function describeFailure(
  error: unknown,
  reason: StopReason | undefined,
  text: string,
  previous: PreviousReply | undefined,
): Failure {
  const { row, ...failure } = failureOfNewReply(error, reason, text);
  // `previous` was read under the lock: the row still holds exactly that.
  if (previous !== undefined && !hasText(text)) return failure;
  return { ...failure, row };
}

/**
 * How a reply whose row held nothing before fails. Decided from why the call
 * was aborted, never from the error: the model call fails with the same
 * `LlmError('aborted')` whatever the reason.
 */
function failureOfNewReply(
  error: unknown,
  reason: StopReason | undefined,
  text: string,
): Failure & Required<Pick<Failure, 'row'>> {
  if (reason !== undefined && reason !== 'idle') {
    // The client left, the conversation is being deleted or the server is closing: no event.
    return {
      row: { status: error instanceof LlmError ? 'interrupted' : 'error', content: text },
      outcome: reason === 'client' ? 'stopped' : 'interrupted',
    };
  }
  if (!(error instanceof LlmError)) {
    return {
      row: { status: 'error', content: text },
      code: 'internal',
      outcome: 'error:internal',
    };
  }
  if (hasText(text)) {
    return {
      row: { status: 'interrupted', content: text },
      code: 'interrupted',
      outcome: 'error:interrupted',
    };
  }
  const code = reason === 'idle' ? 'llm_timeout' : 'llm_error';
  return { row: { status: 'error', content: '' }, code, outcome: `error:${code}` };
}

/**
 * Generates the reply to the conversation and streams it: `start`, one `delta`
 * per piece of text, then `done`, or an `error` event. Shared by a new message
 * and a retry.
 *
 * Never throws. The stream is already hijacked, so Fastify's error handler can
 * no longer answer: whatever happens, this function clears its timers, closes
 * the stream, aborts the model call and releases the lock.
 */
export async function streamAssistantReply(context: ReplyContext): Promise<void> {
  const { db, llm, activeReplies, controller, stream, timers, conversationId, assistantMessageId } =
    context;
  const startedAt = performance.now();
  let text = '';
  let outcome: ReplyOutcome = 'error:internal';
  let unexpected: { error: unknown } | undefined;
  let pingTimer: unknown;
  let idleTimer: unknown;
  // Restarted on every chunk: only a model silent for the whole delay is abandoned.
  const armIdleTimer = (): void => {
    timers.clearTimeout(idleTimer);
    idleTimer = timers.setTimeout(() => {
      stopReply(controller, 'idle');
    }, context.idleTimeoutMs);
  };
  try {
    stream.onClientClose(() => {
      stopReply(controller, 'client');
    });
    stream.send({ type: 'start', userMessageId: context.userMessageId, assistantMessageId });
    pingTimer = timers.setInterval(() => {
      stream.ping();
    }, context.pingIntervalMs);
    armIdleTimer();
    const messages = selectHistory(db.messages.list(conversationId), undefined, assistantMessageId);
    for await (const chunk of llm.streamChat({ messages, signal: controller.signal })) {
      armIdleTimer();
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
    const failure = describeFailure(error, stopReasonOf(controller.signal), text, context.previous);
    outcome = failure.outcome;
    // Saved first: sending the event may fail too, and must not lose the text.
    try {
      // Without a row (conversation deleted meanwhile), this changes nothing.
      if (failure.row !== undefined) db.messages.update(assistantMessageId, failure.row);
    } catch (saveError) {
      unexpected ??= { error: saveError };
      if (failure.code !== undefined) {
        failure.code = 'internal';
        outcome = 'error:internal';
      }
    }
    if (failure.code !== undefined) {
      try {
        stream.send({ type: 'error', code: failure.code, message: FAILURE_MESSAGES[failure.code] });
      } catch (sendError) {
        unexpected ??= { error: sendError };
      }
    }
  } finally {
    timers.clearTimeout(idleTimer);
    timers.clearInterval(pingTimer);
    controller.abort();
    activeReplies.finish(conversationId, controller);
    // One line per stream, never the text. Written before closing, which may throw.
    const fields = {
      conversationId,
      outcome,
      durationMs: Math.round(performance.now() - startedAt),
    };
    if (unexpected === undefined) context.log.info(fields, 'reply stream ended');
    else context.log.error({ ...fields, err: unexpected.error }, 'reply stream failed');
    try {
      stream.close();
    } catch {
      // The connection is already broken: there is nothing left to answer, and this must not throw.
    }
  }
}
