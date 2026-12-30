import {
  decodeStreamEvent,
  type ClientInfo,
  splitSseBlocks,
  type Action,
  type ListToolResult,
  type MailCardResult,
  type MealToolResult,
  type MemoryEvent,
  type RecipeToolResult,
  type ReminderToolResult,
  type ReplySource,
  type StreamErrorCode,
  type StreamEvent,
  type TimerToolResult,
  type ToolResultState,
  type TrainingTurnRequest,
} from '@murphy/shared';

import { buildRequest, conversationPath, type Route, type Settings, type Timers } from './client';
import { clientHeaders } from './clientInfo';
import { failureFromResponse, failureMessage, mediaTypeOf, type ApiFailure } from './errors';

export type StreamEndReason = 'done' | 'error' | 'cut' | 'stopped';

/**
 * What a reply stream reports. Handlers are never called during `sendMessage`/`retryLastReply`
 * themselves, and nothing is called after `onEnd`, which comes exactly once, last.
 *
 * Two kinds of failure end with `onEnd('error')`:
 * - `onFailure`: the request failed **before** the stream opened (network, timeout, 401, 404,
 *   second 409, non-SSE answer…), with the same `ApiFailure` as the API client. No `start`
 *   came: for the app, the message is "not sent".
 * - `onError`: the stream opened, then the server sent an `error` event (or an unreadable block).
 *
 * `cut` means the stream closed or went silent without `done` nor `error`: the server may have
 * saved part of the reply, so the app re-reads the messages. After `done`, the end is always
 * `done`, whatever happens next.
 */
export interface StreamHandlers {
  onStart(ids: {
    /** Absent for a turn the app launched (#333): no message of the owner. */
    userMessageId?: string;
    assistantMessageId: string;
  }): void;
  onDelta(text: string): void;
  onDone(messageId: string): void;
  onTitle(title: string): void;
  onError(error: { code: StreamErrorCode; message: string }): void;
  /**
   * Tool events: the store turns them into the steps of the reply (status line, « N étapes »).
   * Optional: a consumer that does not need them keeps working, the events are just dropped.
   */
  onToolStart?(event: {
    toolCallId: string;
    tool?: string;
    label: string;
    /** The arguments of a tool of a service, in one line (« query : vélo », #480). */
    detail?: string;
  }): void;
  /** `state` absent: an older server, the tool is taken to have succeeded. */
  onToolResult?(event: {
    toolCallId: string;
    tool?: string;
    label: string;
    state?: ToolResultState;
    /** The card of an action of Murphy on the lists (#277); absent from the other tools. */
    list?: ListToolResult;
    /** The card of a reminder Murphy created or cancelled (#283); absent from the other tools. */
    reminder?: ReminderToolResult;
    /** The card of a timer Murphy launched or stopped (#283); absent from the other tools. */
    timer?: TimerToolResult;
    /** The card of the mails Murphy shows (#441); absent from the other tools. */
    mail?: MailCardResult;
    /** The card of Murphy's tool of the notebook of recipes (#587); absent from the others. */
    recipe?: RecipeToolResult;
    /** The card of Murphy's tool of the week of meals (#602); absent from the others. */
    meal?: MealToolResult;
    /** The arguments of a tool of a service, in one line (« query : vélo », #480). */
    detail?: string;
  }): void;
  /** An action Murphy proposed, waiting for the owner (`pending`): the card under the reply. */
  onActionProposed?(action: Action): void;
  /** The owner decided on an action while the reply was still streaming: the action as it is now. */
  onActionDecided?(action: Action): void;
  /**
   * Every source of the reply so far, numbered as the model cites them, whenever the list grows.
   * Optional until the chat screen shows them (#141): without it, the event is dropped.
   */
  onSources?(sources: ReplySource[]): void;
  /**
   * What Murphy just did to the memory card, one event per change: the line « Murphy a retenu »
   * under the reply. Optional: without it, the event is dropped.
   */
  onMemory?(event: MemoryEvent): void;
  onFailure(failure: ApiFailure): void;
  onEnd(reason: StreamEndReason): void;
}

export interface StreamDeps {
  getSettings: () => Settings;
  /** `fetch` from `expo/fetch` in the app: React Native's own `fetch` cannot stream a body. */
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  timers: Timers;
  /**
   * What the app says of itself with each message and retry (`clientHeaders`); nothing when
   * absent.
   */
  clientInfo?: ClientInfo;
  /** 15 000 ms by default: without headers by then, the request is aborted as `offline`. */
  connectTimeoutMs?: number;
  /** 45 000 ms by default (the server pings every 15 s): without a byte by then, `cut`. */
  idleTimeoutMs?: number;
}

export interface StreamControl {
  /** Aborts the request, then calls `onEnd('stopped')` (`'done'` after `done`). Idempotent. */
  stop(): void;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
/** Right after a stop, the server answers 409 for a few milliseconds, until the reply is saved. */
const CONFLICT_RETRY_DELAY_MS = 300;
const UNREADABLE = {
  code: 'internal',
  message: failureMessage({ kind: 'invalid-response' }),
} as const;

export function sendMessage(
  deps: StreamDeps,
  conversationId: string,
  content: string,
  handlers: StreamHandlers,
  /** The photos the message carries, sent beforehand (`uploadPhoto`), by id, in order. */
  photoIds: readonly string[] = [],
  /** The documents the message carries, sent beforehand (`POST /documents`), by id, in order. */
  documentIds: readonly string[] = [],
  /** `spoken`: the message was said aloud, Murphy answers short, to be heard (#412). */
  options: { spoken?: boolean } = {},
): StreamControl {
  return openStream(
    deps,
    {
      method: 'POST',
      path: `${conversationPath(conversationId)}/messages`,
      body: {
        content,
        ...(photoIds.length > 0 && { photos: photoIds }),
        ...(documentIds.length > 0 && { documents: documentIds }),
        ...(options.spoken === true && { spoken: true }),
      },
      headers: clientHeaders(deps.clientInfo ?? {}),
    },
    handlers,
  );
}

export function retryLastReply(
  deps: StreamDeps,
  conversationId: string,
  handlers: StreamHandlers,
): StreamControl {
  return openStream(
    deps,
    {
      method: 'POST',
      path: `${conversationPath(conversationId)}/messages/retry`,
      headers: clientHeaders(deps.clientInfo ?? {}),
    },
    handlers,
  );
}

/**
 * A turn of Murphy the app launches, without a message of the owner: a turn of the training in
 * the conversation of a week (#333), the morning briefing in the conversation of a day (#386), or
 * the important mails in the conversation of a batch (#443), or the turn after a card of a tool
 * of a service, done or failed, in the conversation of the card (#499).
 */
export type AppTurn =
  | TrainingTurnRequest
  | { reason: 'briefing' }
  | { reason: 'mail' }
  | { reason: 'action-decided'; actionId: string };

/** The routes of the turns that send no body: the conversation itself says the day or the batch. */
const BODYLESS_TURNS = { briefing: 'briefing-turn', mail: 'mail-turn' } as const;

/**
 * Launches a turn of Murphy the app asks for: the app names the reason only, the server writes
 * the instruction, and the reply streams as any other, without a message of the owner. The
 * briefing and the mails send no body: their day, or their batch, is the conversation's own.
 */
export function startAppTurn(
  deps: StreamDeps,
  conversationId: string,
  turn: AppTurn,
  handlers: StreamHandlers,
): StreamControl {
  const headers = clientHeaders(deps.clientInfo ?? {});
  if (turn.reason === 'action-decided') {
    return openStream(
      deps,
      {
        method: 'POST',
        path: `${conversationPath(conversationId)}/action-turn`,
        body: { actionId: turn.actionId },
        headers,
      },
      handlers,
    );
  }
  return openStream(
    deps,
    turn.reason === 'briefing' || turn.reason === 'mail'
      ? {
          method: 'POST',
          path: `${conversationPath(conversationId)}/${BODYLESS_TURNS[turn.reason]}`,
          headers,
        }
      : {
          method: 'POST',
          path: `${conversationPath(conversationId)}/training-turn`,
          body: turn,
          headers,
        },
    handlers,
  );
}

function openStream(deps: StreamDeps, route: Route, handlers: StreamHandlers): StreamControl {
  const connectTimeoutMs = deps.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const { timers } = deps;
  let controller: AbortController | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  /** The connection timer, then the idle timer: never both at once. */
  let timer: unknown;
  let finished = false;
  let gotDone = false;
  /** Read through a call: TypeScript would keep `finished` narrowed to `false` across awaits. */
  const isFinished = () => finished;

  // Clearing a timer that already fired, or none, does nothing.
  function clearTimer(): void {
    timers.clearTimeout(timer);
  }

  function startTimer(ms: number, onTimeout: () => void): void {
    clearTimer();
    timer = timers.setTimeout(() => {
      try {
        onTimeout();
      } catch {
        // A throw from a timer would crash a release build. `onTimeout` always calls `finish`,
        // so a handler that throws here does so after `onEnd` came, once: nothing is left to do.
      }
    }, ms);
  }

  /**
   * Ends the stream once: aborts the request, then `notify` (skipped after `done`), then `onEnd`,
   * even if `notify` throws.
   */
  function finish(reason: StreamEndReason, notify?: () => void): void {
    if (finished) return;
    finished = true;
    clearTimer();
    controller?.abort();
    reader?.cancel().catch(() => undefined);
    try {
      if (!gotDone) notify?.();
    } finally {
      handlers.onEnd(gotDone ? 'done' : reason);
    }
  }

  /**
   * A handler threw: the stream ends as `cut`, unless `finish` already ran (then `onEnd` came
   * once). Nothing is left to report if `onEnd` throws too.
   */
  function endAfterHandlerError(): void {
    try {
      finish('cut');
    } catch {
      // `onEnd` threw: the stream is over anyway.
    }
  }

  function fail(failure: ApiFailure): void {
    finish('error', () => {
      handlers.onFailure(failure);
    });
  }

  /**
   * One request. Returns the body of the SSE answer, `'conflict'` for a 409 that may be retried,
   * or nothing once finished.
   */
  async function connect(
    settings: Settings,
    mayRetryConflict: boolean,
  ): Promise<ReadableStream<Uint8Array> | 'conflict' | undefined> {
    controller = new AbortController();
    const { url, init } = buildRequest(settings, route, controller.signal);
    startTimer(connectTimeoutMs, () => {
      fail({ kind: 'offline' });
    });
    let response: Response;
    let text: string;
    try {
      response = await deps.fetch(url, init);
      if (isFinished()) return undefined;
      if (response.ok && mediaTypeOf(response) === 'text/event-stream' && response.body !== null)
        return response.body;
      // The connection timer covers the error body too.
      text = await response.text();
    } catch {
      // Network failure, refused redirect, timeout or stop. The error is dropped: no detail leaks.
      fail({ kind: 'offline' });
      return undefined;
    }
    if (isFinished()) return undefined;
    clearTimer();
    if (response.status === 409 && mayRetryConflict) return 'conflict';
    // Same rules as the API client; a success that is not a stream gives `invalid-response`.
    fail(
      failureFromResponse(response, text, {
        conversationRoute: true,
        secret: settings.accessToken,
      }),
    );
    return undefined;
  }

  function dispatch(event: StreamEvent): void {
    switch (event.type) {
      case 'start':
        handlers.onStart({
          ...(event.userMessageId !== undefined && { userMessageId: event.userMessageId }),
          assistantMessageId: event.assistantMessageId,
        });
        break;
      case 'delta':
        handlers.onDelta(event.text);
        break;
      case 'done':
        gotDone = true;
        handlers.onDone(event.messageId);
        break;
      case 'title':
        handlers.onTitle(event.title);
        break;
      case 'error':
        finish('error', () => {
          handlers.onError({ code: event.code, message: event.message });
        });
        break;
      case 'tool-start':
        handlers.onToolStart?.({
          toolCallId: event.toolCallId,
          ...(event.tool !== undefined && { tool: event.tool }),
          label: event.label,
          ...(event.detail !== undefined && { detail: event.detail }),
        });
        break;
      case 'tool-result':
        handlers.onToolResult?.({
          toolCallId: event.toolCallId,
          ...(event.tool !== undefined && { tool: event.tool }),
          label: event.label,
          ...(event.state !== undefined && { state: event.state }),
          ...(event.list !== undefined && { list: event.list }),
          ...(event.reminder !== undefined && { reminder: event.reminder }),
          ...(event.timer !== undefined && { timer: event.timer }),
          ...(event.mail !== undefined && { mail: event.mail }),
          ...(event.recipe !== undefined && { recipe: event.recipe }),
          ...(event.meal !== undefined && { meal: event.meal }),
          ...(event.detail !== undefined && { detail: event.detail }),
        });
        break;
      case 'action-proposed':
        handlers.onActionProposed?.(event.action);
        break;
      case 'action-decided':
        handlers.onActionDecided?.(event.action);
        break;
      case 'sources':
        handlers.onSources?.(event.sources);
        break;
      case 'memory':
        handlers.onMemory?.(event.event);
        break;
    }
  }

  /** `last`: the final flush, whose block had no blank line after it and may be truncated. */
  function handleBlocks(blocks: string[], last = false): void {
    for (const block of blocks) {
      if (finished) return;
      let event: StreamEvent | null;
      try {
        event = decodeStreamEvent(block);
      } catch {
        if (last) {
          // An unfinished last event is dropped, as in SSE: the stream was cut.
          finish('cut');
        } else {
          finish('error', () => {
            handlers.onError(UNREADABLE);
          });
        }
        return;
      }
      // `null`: a ping or an event type this version does not know.
      if (event !== null) dispatch(event);
    }
  }

  async function read(body: ReadableStream<Uint8Array>): Promise<void> {
    const streamReader = body.getReader();
    reader = streamReader;
    const decoder = new TextDecoder();
    const onIdle = () => {
      finish('cut');
    };
    let rest = '';
    startTimer(idleTimeoutMs, onIdle);
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await streamReader.read();
      } catch {
        // The connection broke, or the request was aborted (then `finish` already ran).
        finish('cut');
        return;
      }
      if (finished) return;
      if (chunk.done) {
        handleBlocks(splitSseBlocks(rest + decoder.decode() + '\n\n').blocks, true);
        finish('cut');
        return;
      }
      startTimer(idleTimeoutMs, onIdle);
      const split = splitSseBlocks(rest + decoder.decode(chunk.value, { stream: true }));
      rest = split.rest;
      handleBlocks(split.blocks);
    }
  }

  async function run(): Promise<void> {
    // Handlers never run during the call itself, and an immediate stop sends nothing.
    await Promise.resolve();
    if (finished) return;
    let settings: Settings;
    try {
      settings = deps.getSettings();
    } catch {
      // Unreadable settings: the server cannot be reached. The original error is dropped too.
      fail({ kind: 'offline' });
      return;
    }
    let body = await connect(settings, true);
    if (body === 'conflict') {
      await deps.sleep(CONFLICT_RETRY_DELAY_MS);
      if (isFinished()) return;
      // A second 409 is the error.
      body = await connect(settings, false);
    }
    if (body !== undefined && body !== 'conflict') await read(body);
  }

  run().catch(endAfterHandlerError);
  return {
    stop() {
      finish('stopped');
    },
  };
}
