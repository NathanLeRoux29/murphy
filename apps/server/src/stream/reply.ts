import {
  renumberCitations,
  type ActivityEntry,
  type ClientInfo,
  type Message,
  type MessageStatus,
  type StreamErrorCode,
} from '@murphy/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { INTERNAL_MESSAGE } from '../errors.js';
import { LlmError, NO_THINKING, type LlmClient } from '../llm/client.js';
import { sentDocumentParts, type ScannedPage } from '../llm/documents.js';
import { selectHistory, shownPhotos } from '../llm/history.js';
import { documentTitle, generateTitle, photoTitle } from '../llm/title.js';
import { chatInstructions } from '../llm/chatInstructions.js';
import { ReplyMemory } from '../memory/replyMemory.js';
import type { Timers } from '../timers.js';
import { serverTimeZone } from '../tools/date.js';
import { MEMORY_TOOL_NAME } from '../tools/memory.js';
import type { ReplyActions, ToolDefinition } from '../tools/registry.js';
import { CALENDAR_EVENTS_TOOL_NAME } from '../tools/calendarEvents.js';
import { GMAIL_SEND_TOOL_NAME } from '../tools/gmailWrite.js';
import { DOCUMENTS_TOOL_NAME } from '../tools/documents.js';
import { gmailOffered, isGmailTool } from '../tools/gmailCommon.js';
import { MEALS_TOOL_NAME } from '../tools/meals.js';
import { PANTRY_TOOL_NAME } from '../tools/pantry.js';
import { RECIPES_TOOL_NAME } from '../tools/recipes.js';
import { REPORT_ISSUE_TOOL_NAME } from '../tools/reportIssue.js';
import { SEARCH_CONVERSATIONS_TOOL_NAME } from '../tools/searchConversations.js';
import { ReplySources } from '../tools/sources.js';
import { WEB_SEARCH_TOOL_NAME } from '../tools/webSearch.js';
import { TRAINING_READ_TOOL_NAME } from '../tools/trainingRead.js';
import { TRAINING_HELD_TOOL_NAMES, trainingConversation } from '../tools/trainingOffer.js';
import type { ActionWatchers } from '../actions/watchers.js';
import type { McpTools } from '../mcp/tools.js';
import { ReplyActivity } from './activity.js';
import type { SseStream } from './sse.js';

/**
 * Why a reply was aborted before its end: `user`, the owner stopped it (`POST
 * /conversations/:id/stop`). A client that leaves no longer stops it (#526): the reply goes on to
 * its end, and the app reads it again. `given-up`, the client left before the stream opened.
 */
type StopReason = 'user' | 'given-up' | 'idle' | 'delete' | 'shutdown';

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

function ignore(): void {
  // Only the settling matters: each promise's own caller handles its result and its failure.
}

/**
 * The replies being generated, one at most per conversation. The entry is the
 * lock: it stays until the reply calls `finish`, even once aborted.
 *
 * Each reply's promise is tracked apart, until it settles: the lock is released
 * at `done`, while the reply still names the conversation and logs its end.
 */
export class ActiveReplies {
  readonly #controllers = new Map<string, AbortController>();
  /** Settle with the replies, never reject: what a shutdown waits for. */
  readonly #running = new Set<Promise<void>>();
  /** Set on shutdown: no reply starts any more. */
  #closed = false;

  /** Keeps `reply` until it settles, for `abortAll` to wait for it; returns it unchanged. */
  track(reply: Promise<void>): Promise<void> {
    const settled: Promise<void> = reply.then(ignore, ignore).then(() => {
      this.#running.delete(settled);
    });
    this.#running.add(settled);
    return reply;
  }

  /** How many tracked replies have not settled yet. */
  get inFlight(): number {
    return this.#running.size;
  }

  /** Whether the server is shutting down: `start` then refuses every reply. */
  get closed(): boolean {
    return this.#closed;
  }

  /** Takes the lock; `undefined` when a reply is already in progress or once shut down. */
  start(conversationId: string): AbortController | undefined {
    if (this.#closed || this.#controllers.has(conversationId)) return undefined;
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

  /**
   * Whether a reply of the conversation is in progress: its row, the last of the conversation,
   * is not written yet (#526).
   */
  running(conversationId: string): boolean {
    return this.#controllers.has(conversationId);
  }

  /** The owner stops the reply of the conversation, if one is in progress (#526). */
  stop(conversationId: string): void {
    const controller = this.#controllers.get(conversationId);
    if (controller !== undefined) stopReply(controller, 'user');
  }

  /** The conversation is being deleted. */
  abort(conversationId: string): void {
    const controller = this.#controllers.get(conversationId);
    if (controller !== undefined) stopReply(controller, 'delete');
  }

  /**
   * The server is shutting down: no reply starts any more, every reply is
   * aborted, then this resolves once every tracked reply has settled. It never
   * rejects; it waits without limit.
   */
  async abortAll(): Promise<void> {
    this.#closed = true;
    for (const controller of this.#controllers.values()) stopReply(controller, 'shutdown');
    await Promise.all(this.#running);
  }
}

interface TitleGeneration {
  readonly controller: AbortController;
  /** Settles with the generation, never rejects: what a shutdown waits for. */
  settled: Promise<void>;
}

/**
 * The titles being generated, one at most per conversation. Separate from
 * `ActiveReplies`: the reply's lock is released at `done`, before the title is
 * generated, and the title has its own abort signal.
 */
export class TitleGenerations {
  readonly #running = new Map<string, TitleGeneration>();
  /** Set on shutdown: no generation starts any more. */
  #closed = false;

  /**
   * Runs `generate` with its own abort signal; `undefined`, without calling it,
   * when a title is already being generated for the conversation or once the
   * server is shutting down.
   */
  run<T>(
    conversationId: string,
    generate: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> | undefined {
    if (this.#closed || this.#running.has(conversationId)) return undefined;
    // Registered before `generate` runs: it may fail synchronously, and must free the conversation.
    const generation: TitleGeneration = {
      controller: new AbortController(),
      settled: Promise.resolve(),
    };
    this.#running.set(conversationId, generation);
    const result = (async () => {
      try {
        return await generate(generation.controller.signal);
      } finally {
        this.#running.delete(conversationId);
      }
    })();
    generation.settled = result.then(ignore, ignore);
    return result;
  }

  /** The conversation is being deleted: its title would have nowhere to go. */
  abort(conversationId: string): void {
    this.#running.get(conversationId)?.controller.abort();
  }

  /**
   * The server is shutting down: no generation starts any more. Resolves once
   * every generation has settled, even one that ignores its signal.
   */
  async abortAll(): Promise<void> {
    this.#closed = true;
    const generations = [...this.#running.values()];
    for (const generation of generations) generation.controller.abort();
    await Promise.all(generations.map((generation) => generation.settled));
  }
}

/** Settings shared by every reply of the app. */
export interface ReplySettings {
  /** The model call is abandoned after this long without any chunk. */
  idleTimeoutMs: number;
  /** A `ping` keeps the connection alive at this interval while the stream is open. */
  pingIntervalMs: number;
  /** The title request is abandoned after this long, for the fallback title. */
  titleTimeoutMs: number;
  timers: Timers;
  /**
   * The tools the model may call. The idle timeout is paused from a call's `tool-start` to its
   * `tool-result`: each tool gives up on its own deadline. A call starts when the model announces
   * it, so a model going silent between that and the end of its response is not caught by it.
   */
  tools: readonly ToolDefinition[];
  /**
   * The tools of the services the owner plugged in (MCP), read from the catalog at each reply and
   * added to `tools`; none by default.
   */
  mcp?: McpTools | undefined;
  /**
   * Google can be connected again from the app (`appConnectReady`): the instructions send the
   * owner to Réglages › Google when the access is lost, else to the PC (#570).
   */
  googleAppConnect?: boolean | undefined;
}

export interface ReplyContext extends ReplySettings {
  db: Db;
  llm: LlmClient;
  activeReplies: ActiveReplies;
  titles: TitleGenerations;
  /** Where a decision on the reply's action, taken while it streams, finds the stream. */
  actionWatchers: ActionWatchers;
  /** The lock taken with `activeReplies.start(conversationId)`. */
  controller: AbortController;
  /** Already open: from here on, only this function answers the client. */
  stream: SseStream;
  log: Pick<FastifyBaseLogger, 'info' | 'error'>;
  conversationId: string;
  /**
   * The owner said the message aloud (#412): the reply is short, to be heard. For this turn
   * alone: never stored, a retry or the next message gets the usual reply.
   */
  spoken?: boolean | undefined;
  /** The message of the owner the reply answers; absent for a turn the app launched (#333). */
  userMessageId?: string | undefined;
  /** The row to fill, created or reused by the caller. */
  assistantMessageId: string;
  /** What the app said of itself with the request (`clientInfoSchema`): for an action's card. */
  client: ClientInfo;
  /**
   * Reads the file of a photo the model sees (`shownPhotos`); `undefined` when it is gone, the
   * model then gets the note.
   */
  readPhoto: (photoId: string) => Promise<Buffer | undefined>;
  /**
   * Reads the images (JPEG, in order, each with its page) of the first pages of a scanned PDF sent
   * with the message the reply answers (`sentDocumentParts`); none when it has none, the model
   * then gets the note that it cannot be read. None by default.
   */
  readScannedPages?: (documentId: string) => Promise<readonly ScannedPage[]>;
  /**
   * What the row held before, when the reply regenerates it (retry): kept as it
   * was if the reply ends without any new text. Absent for a new row.
   */
  previous?: PreviousReply;
}

/** What a reply row held before it is regenerated: only one that did not complete is. */
export interface PreviousReply {
  content: string;
  status: Exclude<MessageStatus, 'complete'>;
  /** Its tool bubbles; absent when it had none. */
  activity?: readonly ActivityEntry[];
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
type ReplyOutcome = 'complete' | 'stopped' | 'given-up' | 'interrupted' | `error:${FailureCode}`;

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

/** What the log says of a reply aborted for `reason`. */
function outcomeOfStop(reason: StopReason): ReplyOutcome {
  if (reason === 'user') return 'stopped';
  return reason === 'given-up' ? 'given-up' : 'interrupted';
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
    // The owner stopped it, the conversation is being deleted or the server is closing: no event.
    return {
      row: { status: error instanceof LlmError ? 'interrupted' : 'error', content: text },
      outcome: outcomeOfStop(reason),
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

/** The tools of a reply's bubbles, by name, each once, in the order of their first bubble. */
function toolsOf(activity: readonly ActivityEntry[] | undefined): string[] {
  return [...new Set((activity ?? []).flatMap(({ tool }) => tool ?? []))];
}

/**
 * The tools of Murphy's reply before the one being generated: the last reply ahead of the owner's
 * message it answers, the one a report most likely speaks of. None without such a reply.
 */
function previousReplyTools(messages: Message[], askedId: string): string[] {
  const asked = messages.findIndex(({ id }) => id === askedId);
  const before = messages.slice(0, Math.max(asked, 0)).findLast(({ role }) => role === 'assistant');
  return toolsOf(before?.activity);
}

/**
 * The first user message of the conversation, when it is the one being
 * answered: only that reply may name the conversation. Decided from the stored
 * messages, so a retry of the first exchange qualifies too.
 */
function firstQuestionOf(
  messages: Message[],
  userMessageId: string | undefined,
): Message | undefined {
  if (userMessageId === undefined) return undefined;
  const first = messages.find((message) => message.role === 'user');
  return first?.id === userMessageId ? first : undefined;
}

/** No image for any scanned PDF: the model is told the scan cannot be read yet. */
function noScannedPages(): Promise<readonly ScannedPage[]> {
  return Promise.resolve([]);
}

/**
 * The title of the conversation its first question names: asked of the model from its text, or,
 * without text, the name of its first document, or « Photo » for photos alone, without asking
 * anything.
 */
function titleOf(
  context: ReplyContext,
  { content, photos = [], documents = [] }: Message,
  signal: AbortSignal,
) {
  const [document] = documents;
  if (content === '' && document !== undefined) return Promise.resolve(documentTitle(document));
  if (content === '' && photos.length > 0) return Promise.resolve(photoTitle(photos.length));
  return generateTitle(context.llm, content, {
    signal,
    timeoutMs: context.titleTimeoutMs,
    timers: context.timers,
  });
}

/**
 * Generates a title and saves it if the conversation still has none; the
 * `title` event is sent only then. Returns whether it was saved. A title
 * abandoned because the server shuts down is not saved.
 */
async function nameConversation(context: ReplyContext, firstQuestion: Message): Promise<boolean> {
  const { db, conversationId } = context;
  // Renamed or deleted meanwhile: there is nothing to name.
  if (db.conversations.get(conversationId)?.title !== null) return false;
  const named = context.titles.run(conversationId, async (signal) => {
    const title = await titleOf(context, firstQuestion, signal);
    if (signal.aborted) return false;
    // False when the conversation was renamed or deleted during the generation.
    if (!db.conversations.setTitleIfEmpty(conversationId, title)) return false;
    // A no-op once the client has left: the title is saved all the same.
    context.stream.send({ type: 'title', title });
    return true;
  });
  // Another reply is already naming the conversation.
  if (named === undefined) return false;
  return named;
}

/**
 * Generates the reply to the conversation and streams it: `start`, one `delta`
 * per piece of text, with `tool-start` and `tool-result` around each tool call,
 * in the order they come, then `done`, or an `error` event. Shared by a new
 * message and a retry. After the first complete reply of a conversation without
 * a title, a `title` event follows `done`.
 *
 * The tool bubbles are saved in the reply row as they change; a bubble still
 * running when the reply ends is saved as cancelled.
 *
 * Each change the memory tool makes to the card is sent in a `memory` event as it is
 * made, already saved with the reply: the tool shows no bubble.
 *
 * The action a write tool proposes is sent in an `action-proposed` event, already saved with the
 * reply; a decision the owner takes on it before `done` follows in an `action-decided` event.
 *
 * The sources the tools number, web pages and messages of earlier conversations,
 * are sent in full, in a `sources` event, whenever their list grows. The text
 * streams as the model writes it; when the reply stops, whatever the way, its row
 * gets the text renumbered and the sources it cites (`renumberCitations`): those
 * the owner sees, and the model on the next turns.
 *
 * The reply ends at `done`: the lock is released at once, so the next message
 * can be sent while the title is generated, and from then on nothing changes
 * the reply row nor sends an `error` event.
 *
 * Never throws. The stream is already hijacked, so Fastify's error handler can
 * no longer answer: whatever happens, this function clears its timers, closes
 * the stream, aborts the model call and releases the lock.
 */
export async function streamAssistantReply(context: ReplyContext): Promise<void> {
  const { db, llm, activeReplies, controller, stream, timers, conversationId, assistantMessageId } =
    context;
  const startedAt = performance.now();
  let firstTokenAt: number | undefined;
  let text = '';
  let outcome: ReplyOutcome = 'error:internal';
  let titled = false;
  let unexpected: { error: unknown } | undefined;
  let pingTimer: unknown;
  let idleTimer: unknown;
  let firstQuestion: Message | undefined;
  const activity = new ReplyActivity();
  // The sources this reply sees, numbered for it alone: the next reply starts from 1 again.
  const sources = new ReplySources();
  // How many sources the app has: the list is sent again whenever it grows.
  let sourcesSent = 0;
  // Whether this reply wrote its bubbles to the row: a row left as it was gets its own back.
  let activitySaved = false;
  // Until the reply is over: a decision on its action then goes into its stream.
  const stopWatching = context.actionWatchers.watch(assistantMessageId, (action) => {
    stream.send({ type: 'action-decided', action });
  });
  // Restarted on every chunk: only a model silent for the whole delay is abandoned. Paused while a
  // tool runs: no chunk comes until its result, and the tool has its own deadline.
  const armIdleTimer = (): void => {
    timers.clearTimeout(idleTimer);
    if (activity.running > 0) return;
    idleTimer = timers.setTimeout(() => {
      stopReply(controller, 'idle');
    }, context.idleTimeoutMs);
  };
  try {
    try {
      // A client that leaves no longer stops the reply (#526): it goes on to its end, saved for
      // the app to read again. Only one gone before the stream opened stops it: its request was
      // given up before any answer, as a stop before the lock would be lost.
      if (stream.closed) stopReply(controller, 'given-up');
      stream.send({
        type: 'start',
        ...(context.userMessageId === undefined ? {} : { userMessageId: context.userMessageId }),
        assistantMessageId,
      });
      pingTimer = timers.setInterval(() => {
        stream.ping();
      }, context.pingIntervalMs);
      armIdleTimer();
      const history = db.messages.list(conversationId);
      const prompts = db.messages.prompts(conversationId);
      // The mails of the batch a notification opened (#440) come from the server: the replies of
      // its conversation may show them (`gmail_show`), as if a search of the reply found them.
      for (const alert of db.mailAlerts.conversationBatch(conversationId) ?? []) {
        sources.mails.add({
          id: alert.messageId,
          threadId: alert.threadId,
          subject: alert.subject,
        });
      }
      firstQuestion = firstQuestionOf(history, context.userMessageId);
      const sent = history.find(({ id }) => id === context.userMessageId)?.documents ?? [];
      const conversationExists = (id: string) => db.conversations.get(id) !== undefined;
      const messages = selectHistory(history, undefined, assistantMessageId, {
        conversationExists,
        // Within the same budget as the history: a photo of a message left out is not read.
        photos: await shownPhotos(
          history,
          context.readPhoto,
          undefined,
          assistantMessageId,
          prompts,
          { conversationExists },
        ),
        // The text of the documents sent with the message answered; awaited only when there are.
        documents:
          sent.length === 0
            ? new Map()
            : await sentDocumentParts(sent, {
                parts: (id) => db.documents.parts(id),
                scannedPages: context.readScannedPages ?? noScannedPages,
              }),
        prompts,
        actionResults: db.actions.modelResults(conversationId),
      });
      const holdsPhotos = history.some(({ photos }) => photos !== undefined && photos.length > 0);
      const holdsDocuments = history.some(
        ({ documents }) => documents !== undefined && documents.length > 0,
      );
      // The documents tool reads those of the conversation: offered only when it holds any. The
      // tools of Gmail, only while the connection holds its right: read at each reply, so that a
      // connection made again on the PC opens them at the next one.
      const gmail = gmailOffered(db);
      // The tools of the services, read at each reply: one switched on, paused or whose server
      // came back counts from the next reply on.
      const external = context.mcp?.offered() ?? [];
      const services = context.mcp?.services() ?? [];
      const tools = [
        ...context.tools.filter(
          ({ name }) =>
            (holdsDocuments || name !== DOCUMENTS_TOOL_NAME) && (gmail || !isGmailTool(name)),
        ),
        ...external,
      ];
      const offered = (name: string): boolean => tools.some((tool) => tool.name === name);
      // Outside a conversation of the training, its writes wait for a reading in the reply (#524).
      const heldTraining =
        offered(TRAINING_READ_TOOL_NAME) && !trainingConversation(db, conversationId, history)
          ? TRAINING_HELD_TOOL_NAMES.filter(offered)
          : [];
      // The card as the reply starts, under refs that hold for this reply only.
      const memory = new ReplyMemory({
        messageId: assistantMessageId,
        facts: db.memory.list(),
        emit: (event) => {
          stream.send({ type: 'memory', event });
        },
      });
      const actions: ReplyActions = {
        messageId: assistantMessageId,
        proposed: (action) => {
          stream.send({ type: 'action-proposed', action });
        },
        client: context.client,
        previousTools: previousReplyTools(history, context.userMessageId ?? assistantMessageId),
        toolsUsed: () => toolsOf(activity.entries()),
        proposedSoFar: () => db.actions.byMessage(conversationId).get(assistantMessageId) ?? [],
      };
      // Read once, as the reply starts: the same card and day if the instructions change in the
      // reply, when the held tools come (#524).
      const memoryCard = offered(MEMORY_TOOL_NAME) ? memory.card() : undefined;
      const today = { instant: new Date(db.now()), timeZone: serverTimeZone() };
      // Read at reply time: a personality change applies from the next reply on, and the card
      // from the next reply after a change. Every round of the tool loop sends them as its single
      // system message: those of the tools it offers.
      const instructionsFor = (shown: ReadonlySet<string>): string =>
        chatInstructions(db, {
          webSearch: offered(WEB_SEARCH_TOOL_NAME),
          conversationSearch: offered(SEARCH_CONVERSATIONS_TOOL_NAME),
          memoryCard,
          calendar: offered(CALENDAR_EVENTS_TOOL_NAME),
          gmail: tools.some(({ name }) => isGmailTool(name)),
          googleAppConnect: context.googleAppConnect,
          gmailWrite: offered(GMAIL_SEND_TOOL_NAME),
          reportIssue: offered(REPORT_ISSUE_TOOL_NAME),
          photos: holdsPhotos,
          documents: offered(DOCUMENTS_TOOL_NAME),
          training:
            offered(TRAINING_READ_TOOL_NAME) &&
            (heldTraining.every((name) => shown.has(name)) || 'read'),
          recipes: offered(RECIPES_TOOL_NAME),
          meals: offered(MEALS_TOOL_NAME),
          pantry: offered(PANTRY_TOOL_NAME),
          // Their rules once a tool of a service is offered, or a service cannot be reached.
          mcp:
            external.length > 0 || services.some(({ state }) => state !== 'connected')
              ? { services }
              : undefined,
          // The date of the day, read as the reply starts: the model needs no tool for it.
          today,
          spoken: context.spoken,
        });
      const names = tools.map(({ name }) => name);
      for await (const chunk of llm.streamChat({
        instructions: instructionsFor(
          new Set(names.filter((name) => !heldTraining.includes(name))),
        ),
        messages,
        signal: controller.signal,
        // Said aloud: the voice waits for the first words, a silent reasoning only delays them
        // (#523).
        extraBody: context.spoken === true ? NO_THINKING : undefined,
        tools: {
          definitions: tools,
          db,
          conversationId,
          sources,
          memory,
          actions,
          timers: context.timers,
          ...(heldTraining.length === 0
            ? {}
            : {
                held: {
                  groups: [{ tools: heldTraining, after: [TRAINING_READ_TOOL_NAME] }],
                  instructions: instructionsFor,
                },
              }),
        },
      })) {
        if (chunk.type === 'text') {
          firstTokenAt ??= performance.now();
          text += chunk.text;
          stream.send({ type: 'delta', text: chunk.text });
        } else if (chunk.type === 'tool-start') {
          const { toolCallId, tool } = chunk;
          const label = activity.start(toolCallId, tool, chunk.label, chunk.detail);
          if (label !== undefined) {
            // Saved before it is sent: a reading during the reply already sees the bubble.
            activitySaved = true;
            const entries = activity.entries();
            db.messages.setActivity(assistantMessageId, entries);
            const detail = entries.at(-1)?.detail;
            stream.send({
              type: 'tool-start',
              toolCallId,
              tool,
              label,
              ...(detail === undefined ? {} : { detail }),
            });
          }
        } else if (chunk.type === 'tool-result') {
          const { toolCallId, tool, state } = chunk;
          const cards = {
            ...(chunk.list === undefined ? {} : { list: chunk.list }),
            ...(chunk.reminder === undefined ? {} : { reminder: chunk.reminder }),
            ...(chunk.timer === undefined ? {} : { timer: chunk.timer }),
            ...(chunk.mail === undefined ? {} : { mail: chunk.mail }),
            ...(chunk.recipe === undefined ? {} : { recipe: chunk.recipe }),
            ...(chunk.meal === undefined ? {} : { meal: chunk.meal }),
            ...(chunk.pantry === undefined ? {} : { pantry: chunk.pantry }),
          };
          const detail = activity.detailOf(toolCallId);
          const label = activity.finish(toolCallId, chunk.label, state, cards);
          if (label !== undefined) {
            activitySaved = true;
            db.messages.setActivity(assistantMessageId, activity.entries());
            stream.send({
              type: 'tool-result',
              toolCallId,
              tool,
              label,
              state,
              ...cards,
              ...(detail === undefined ? {} : { detail }),
            });
          }
        }
        // A tool numbers its sources while it runs: they follow the chunk during which it did.
        if (sources.size > sourcesSent) {
          sourcesSent = sources.size;
          stream.send({ type: 'sources', sources: sources.list() });
        }
        // After the chunk: a tool that started pauses the timeout, the last result restarts it.
        armIdleTimer();
      }
      // A call announced but never run (the model's response ended otherwise) is cancelled.
      activity.cancelRunning();
      const cited = renumberCitations(text, sources.list());
      db.messages.update(assistantMessageId, {
        content: cited.text,
        status: 'complete',
        activity: activity.entries(),
        sources: cited.sources,
      });
      stream.send({ type: 'done', messageId: assistantMessageId });
      outcome = 'complete';
    } catch (error) {
      // An `LlmError` carries nothing worth logging; anything else is a bug.
      // The first unexpected error is the one logged: later ones are its consequences.
      if (!(error instanceof LlmError)) unexpected = { error };
      const failure = describeFailure(
        error,
        stopReasonOf(controller.signal),
        text,
        context.previous,
      );
      outcome = failure.outcome;
      // No event closes them: the end of the reply does, and the saved row says how they ended.
      activity.cancelRunning();
      // Saved first: sending the event may fail too, and must not lose the text.
      try {
        // Without a row (conversation deleted meanwhile), this changes nothing.
        if (failure.row !== undefined) {
          const cited = renumberCitations(failure.row.content, sources.list());
          db.messages.update(assistantMessageId, {
            status: failure.row.status,
            content: cited.text,
            activity: activity.entries(),
            sources: cited.sources,
          });
        } else if (activitySaved) {
          // The row stays as it was: its own bubbles go back with its text.
          db.messages.setActivity(assistantMessageId, context.previous?.activity ?? []);
        }
      } catch (saveError) {
        unexpected ??= { error: saveError };
        if (failure.code !== undefined) {
          failure.code = 'internal';
          outcome = 'error:internal';
        }
      }
      if (failure.code !== undefined) {
        try {
          stream.send({
            type: 'error',
            code: failure.code,
            message: FAILURE_MESSAGES[failure.code],
          });
        } catch (sendError) {
          unexpected ??= { error: sendError };
        }
      }
    }

    // The reply is over, whatever its end. All synchronous: no other request
    // can come in between.
    stopWatching();
    timers.clearTimeout(idleTimer);
    controller.abort();
    activeReplies.finish(conversationId, controller);

    if (outcome === 'complete' && firstQuestion !== undefined) {
      // Its own failures never reach the reply: no `error` event, the row stays complete.
      try {
        titled = await nameConversation(context, firstQuestion);
      } catch (error) {
        unexpected ??= { error };
      }
    }
  } finally {
    stopWatching();
    timers.clearTimeout(idleTimer);
    timers.clearInterval(pingTimer);
    controller.abort();
    activeReplies.finish(conversationId, controller);
    // One line per stream, never a text nor the title. Written before closing, which may throw.
    const fields = {
      conversationId,
      outcome,
      titled,
      durationMs: Math.round(performance.now() - startedAt),
      ...(firstTokenAt === undefined ? {} : { firstTokenMs: Math.round(firstTokenAt - startedAt) }),
      // In code points, as the API schemas count characters.
      chars: Array.from(text).length,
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
