import {
  createMessageRequestSchema,
  MAX_TOOL_CALLS_PER_REPLY,
  renumberCitations,
  type Action,
  type ActivityEntry,
  type MemoryEvent,
  type MemoryOrigin,
  type MessageRole,
  type MessageStatus,
  type ReplySource,
  type StreamErrorCode,
} from '@murphy/shared';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { api, streamDeps } from '../api';
import type { ApiClient, ServerMessage, Timers } from '../api/client';
import { failureMessage, failureOf, type ApiFailure } from '../api/errors';
import {
  retryLastReply,
  sendMessage,
  type StreamControl,
  type StreamDeps,
  type StreamHandlers,
} from '../api/stream';
import { systemTimers } from '../api/timers';
import { useConversationStore } from './conversations';

/**
 * `streaming` while the reply arrives; `retrying` while a retry waits for its first visible text
 * (the old text stays); `unsent` for a message of the user the server did not get; otherwise the
 * status the server saved.
 */
export type ChatMessageStatus = MessageStatus | 'streaming' | 'retrying' | 'unsent';

/**
 * A tool Murphy used during a reply: a tool bubble of the server (its label is ready to show after
 * « Murphy »; without `tool`, saved before the server kept it, it shows as an unknown tool), and
 * the tool call, given by the stream only.
 */
export type ActivityStep = ActivityEntry & { toolCallId?: string };

/**
 * What the owner did from the line « Murphy a retenu », kept by the line until the messages are
 * read again: the fact corrected (its new text and origin), or deleted.
 */
type MemoryTrace =
  { kind: 'corrected'; text: string; origin: MemoryOrigin } | { kind: 'deleted'; text: string };

/** What Murphy did to the memory card during a reply, and what the owner did since, if anything. */
export type ChatMemoryEvent = MemoryEvent & { trace?: MemoryTrace };

export interface ChatMessage {
  /** Stable list key: the server id for loaded messages, a local key for the ones sent here. */
  key: string;
  /** The server id, once known (`start` for a message sent here). */
  id: string | null;
  role: MessageRole;
  /**
   * The text as shown. For a reply that has sources, its citations are renumbered as `sources`
   * numbers them (`renumberCitations`): `[n]` in the text is `sources[n - 1]`.
   */
  content: string;
  status: ChatMessageStatus;
  /**
   * The sources the reply cites, numbered 1, 2, 3… as its text shows them: as saved by the
   * server, or renumbered here while the reply streams, earlier conversations included (the reply
   * shows the web pages only, `AssistantMessage`). Absent when it cites none.
   */
  sources?: readonly ReplySource[];
  /** The tools Murphy used during the reply, in order. Absent when it used none. */
  activity?: readonly ActivityStep[];
  /**
   * What Murphy did to the memory card during the reply, in order: the line « Murphy a retenu ».
   * Absent when he changed nothing.
   */
  memory?: readonly ChatMemoryEvent[];
  /**
   * The action the reply proposed to the owner (one at most), as it stands now: the card under the
   * reply. Absent when it proposed none.
   */
  actions?: readonly Action[];
}

interface MessagesState {
  /** The open conversation. Its title belongs to the conversation list (`conversations.ts`). */
  conversationId: string | null;
  /** The message keys, oldest first: the list subscribes to this array only. */
  keys: string[];
  /** The messages by key: each cell subscribes to its own entry. */
  messages: Record<string, ChatMessage>;
  /** Whether the messages of the open conversation have been read once. */
  loaded: boolean;
  /** From a send until `done` or the end of its stream: the send button is a stop button. */
  replying: boolean;
  /** The last error, one line of French text. Cleared by the next send or a successful read. */
  error: string | null;
  /**
   * The code of the stream `error` event behind `error` (`llm_error`, `interrupted`…), `null`
   * for any other error and when there is none.
   */
  errorCode: StreamErrorCode | null;
  /**
   * The kind of the failed call behind `error` (`offline`, `server`…), `null` for a stream
   * `error` event and when there is none: the screen leaves an `offline` one to the banner.
   */
  errorKind: ApiFailure['kind'] | null;
  /**
   * Opens a conversation: stops the reply in progress, then reads its messages. The
   * conversation already open is kept as is, its reply included, and only read again.
   */
  open(conversationId: string): Promise<void>;
  /**
   * Reads the messages of the open conversation again. Unsent messages stay, at the end. Does
   * nothing while a reply is coming.
   */
  reload(): Promise<void>;
  /**
   * Sends a message (trimmed, validated by the shared schema) to the open conversation.
   * Returns `false`, sending nothing, when the text is empty or too long, the conversation is
   * not loaded yet, or a reply is coming.
   */
  send(content: string): boolean;
  /**
   * Opens a conversation just created here, known to be empty (nothing is read), and sends its
   * first message, like `send`. The reply in progress elsewhere is stopped, as by `open`. Returns
   * `false`, opening and sending nothing, when the text is empty or too long.
   */
  sendFirst(conversationId: string, content: string): boolean;
  /**
   * Sends an `unsent` message again, as a new message at the end. Returns `false`, sending
   * nothing, when `key` is not an unsent message or `send` would refuse.
   */
  resend(key: string): boolean;
  /**
   * Generates the last reply again (retry route), when it ended in `error` or `interrupted`. Its
   * text stays until the new reply brings visible text. Returns `false`, sending nothing,
   * otherwise, or when `send` would refuse.
   */
  retry(): boolean;
  /** Stops the reply in progress: the partial text stays. */
  stop(): void;
  /**
   * Leaves the open conversation, deleted: stops the reply in progress, ignores what its stream
   * and reads bring afterwards, and empties the messages and the error. Nothing is read.
   */
  reset(): void;
  /** Shows the memory events an undo changed (`undone`), wherever they are, as the server gives them. */
  applyMemoryEvents(events: readonly MemoryEvent[]): void;
  /**
   * The owner corrected this fact from a line: every line of the fact keeps the trace (its new
   * text and origin), and none offers an undo any more, which the server would refuse.
   */
  markMemoryCorrected(factId: string, fact: { text: string; origin: MemoryOrigin }): void;
  /**
   * The owner deleted this fact from a line: every line of the fact keeps the trace (« Tu as
   * supprimé : `text` »); the line of a fact forgotten to make room for it goes, as on the server.
   */
  markMemoryDeleted(factId: string, text: string): void;
  /** Shows an action as the server gave it back (a decision, an edit), wherever it is. */
  applyAction(action: Action): void;
  /**
   * Reads the actions of the open conversation again, and only them: after a refusal (409), the
   * card shows where the action stands. Done during a reply too, whose text it leaves alone. A
   * failed read changes nothing: the card already says why the decision failed.
   */
  refreshActions(): Promise<void>;
}

export type MessageStore = UseBoundStore<StoreApi<MessagesState>>;

export interface MessageStoreDeps {
  api: Pick<ApiClient, 'listMessages'>;
  stream: StreamDeps;
  timers: Timers;
  /**
   * Called with each title a stream brings and the conversation of that stream, even when
   * another conversation is open by then (for the conversation list).
   */
  onTitle?: (conversationId: string, title: string) => void;
  /**
   * Called with each failure of a call to the server and its conversation, still open: the app
   * answers `unauthorized` and `not_found` by navigating (`conversations.ts`).
   */
  onFailure?: (failure: ApiFailure, conversationId: string) => void;
  /** Called after each call to the server that succeeded: a read, or a stream that started. */
  onSuccess?: () => void;
}

/**
 * Deltas are gathered for this long before the text is updated: the streaming cell renders at
 * most this often, however small the chunks.
 */
export const DELTA_FLUSH_MS = 50;

/**
 * Once a reply has sources, its text is renumbered (`renumberCitations`, which reads the whole
 * text) at most this often: the text then grows a few times per second instead of twenty.
 */
export const SOURCES_FLUSH_MS = 250;

/** Like the server, a reply counts as written from its first visible character on. */
const VISIBLE = /\S/;

/** The message with this text and these sources: `sources` is left out when there are none. */
function withSources(
  message: ChatMessage,
  content: string,
  sources: readonly ReplySource[],
): ChatMessage {
  if (sources.length > 0) return { ...message, content, sources };
  const next = { ...message, content };
  delete next.sources;
  return next;
}

/** Whether two sources hold the same fields, of the same values: sources hold plain values. */
function sameSource(a: ReplySource, b: ReplySource | undefined): boolean {
  if (b === undefined) return false;
  const fields = Object.entries(a);
  return (
    fields.length === Object.keys(b).length &&
    fields.every(([key, value]) => (b as Record<string, unknown>)[key] === value)
  );
}

function sameSources(a: readonly ReplySource[], b: readonly ReplySource[]): boolean {
  return a.length === b.length && a.every((source, index) => sameSource(source, b[index]));
}

/** The message with these tool steps: `activity` is left out when there are none. */
function withActivity(message: ChatMessage, steps: readonly ActivityStep[]): ChatMessage {
  if (steps.length > 0) return { ...message, activity: steps };
  const next = { ...message };
  delete next.activity;
  return next;
}

/** The message with these memory events: `memory` is left out when there are none. */
function withMemory(message: ChatMessage, events: readonly ChatMemoryEvent[]): ChatMessage {
  if (events.length > 0) return { ...message, memory: events };
  const next = { ...message };
  delete next.memory;
  return next;
}

/** The message with these actions: `actions` is left out when there are none. */
function withActions(message: ChatMessage, actions: readonly Action[]): ChatMessage {
  if (actions.length > 0) return { ...message, actions };
  const next = { ...message };
  delete next.actions;
  return next;
}

/** The action, added at the end, or in place of the one of the same id already there. */
function addAction(actions: readonly Action[], action: Action): readonly Action[] {
  const index = actions.findIndex((known) => known.id === action.id);
  return index === -1 ? [...actions, action] : actions.with(index, action);
}

/** The event, added at the end, or in place of the one of the same id already there. */
function addMemoryEvent(
  events: readonly ChatMemoryEvent[],
  event: MemoryEvent,
): readonly ChatMemoryEvent[] {
  const index = events.findIndex((known) => known.id === event.id);
  return index === -1 ? [...events, event] : events.with(index, event);
}

function fromServer(message: ServerMessage): ChatMessage {
  return withActions(
    withMemory(
      withActivity(
        withSources(
          {
            key: message.id,
            id: message.id,
            role: message.role,
            content: message.content,
            status: message.status,
          },
          message.content,
          message.sources ?? [],
        ),
        message.activity ?? [],
      ),
      message.memory ?? [],
    ),
    message.actions ?? [],
  );
}

/** A message sent here whose request failed `offline`: the server may hold it or not. */
interface PendingCheck {
  text: string;
  /** The ids of the messages shown when it was sent. */
  knownIds: ReadonlySet<string>;
}

/** Whether the server saved it: its last message of the user is this text, and a new one. */
function isSaved(messages: ServerMessage[], check: PendingCheck): boolean {
  const lastUser = messages.findLast((message) => message.role === 'user');
  return lastUser?.content === check.text && !check.knownIds.has(lastUser.id);
}

/**
 * The key of the reply `retry` generates again: the last message the server holds (unsent ones
 * are local only), when it is a reply in `error` or `interrupted`; otherwise `null`.
 */
export function retryableReply({
  keys,
  messages,
}: {
  keys: readonly string[];
  messages: Readonly<Record<string, ChatMessage>>;
}): string | null {
  // From the end: every cell asks on each change of the store, so this stops at the last message.
  const key = keys.findLast((k) => {
    const item = messages[k];
    return item !== undefined && item.status !== 'unsent';
  });
  const last = key === undefined ? undefined : messages[key];
  const failed = last?.status === 'error' || last?.status === 'interrupted';
  return last?.role === 'assistant' && failed ? last.key : null;
}

/** The answer of a read still current: the messages, or a failure and the conversation read. */
type ReadResult =
  | { ok: true; messages: ServerMessage[] }
  | { ok: false; failure: ApiFailure; conversationId: string };

/** The bubble a reply stream writes to. */
interface ReplyTarget {
  /** The conversation of the stream. */
  conversationId: string;
  /** The local message of the user, which `start` gives its server id (a send only). */
  userKey: string | null;
  replyKey: string;
  /**
   * A retry: the status the reply had. Its text and this status stay until the new reply brings
   * visible text, and come back if it ends before.
   */
  previousStatus: ChatMessageStatus | null;
  /** The request failed before the stream opened. */
  onFailure(failure: ApiFailure): void;
}

export function createMessageStore(deps: MessageStoreDeps): MessageStore {
  /** Bumped by `open`: the answers and stream events of a conversation left since are ignored. */
  let generation = 0;
  let localCount = 0;
  /** The stream of the reply in progress, until `done` or its end. */
  let active: StreamControl | null = null;
  /**
   * Bumped by each send and each retry: a read started before it describes an older
   * conversation, so its answer and its error are both ignored.
   */
  let sends = 0;
  /** The messages awaiting the check that follows an `offline` failure, by key. */
  const checking = new Map<string, PendingCheck>();
  /**
   * A read asked by the end of a stream was overtaken by a quick send: it is done again after
   * the next `done`, or at the next end of a stream.
   */
  let staleRead = false;

  return create<MessagesState>()((set, get) => {
    function patch(key: string, change: Partial<ChatMessage>): void {
      const current = get().messages[key];
      if (current === undefined) return;
      set({ messages: { ...get().messages, [key]: { ...current, ...change } } });
    }

    function remove(key: string): void {
      const { keys, messages } = get();
      if (messages[key] === undefined) return;
      set({
        keys: keys.filter((k) => k !== key),
        messages: Object.fromEntries(Object.entries(messages).filter(([k]) => k !== key)),
      });
    }

    /**
     * Rewrites the memory events of every message with `change` (`null`: the event goes). The
     * messages whose events are unchanged keep their object, and the store is left alone when no
     * event changed.
     */
    function changeMemory(change: (event: ChatMemoryEvent) => ChatMemoryEvent | null): void {
      const { messages } = get();
      const changed = Object.values(messages).flatMap((item): [string, ChatMessage][] => {
        const known = item.memory;
        if (known === undefined) return [];
        const events = known.flatMap((event) => {
          const result = change(event);
          return result === null ? [] : [result];
        });
        const same =
          events.length === known.length && events.every((event, index) => event === known[index]);
        return same ? [] : [[item.key, withMemory(item, events)]];
      });
      if (changed.length > 0) set({ messages: { ...messages, ...Object.fromEntries(changed) } });
    }

    function fail(failure: ApiFailure, conversationId: string): void {
      set({ error: failureMessage(failure), errorCode: null, errorKind: failure.kind });
      deps.onFailure?.(failure, conversationId);
    }

    /** Whether a send, a resend or a retry may start now. */
    function canSend(): boolean {
      const { conversationId, loaded, replying } = get();
      return conversationId !== null && loaded && !replying;
    }

    /**
     * Reads the messages. `null` when the answer is out of date: another conversation opened, or
     * a message was sent.
     */
    async function fetchMessages(): Promise<ReadResult | null> {
      const id = get().conversationId;
      if (id === null) return null;
      const readGeneration = generation;
      const readSends = sends;
      const outdated = () => readGeneration !== generation || readSends !== sends;
      try {
        const messages = await deps.api.listMessages(id);
        deps.onSuccess?.();
        return outdated() ? null : { ok: true, messages };
      } catch (error) {
        return outdated() ? null : { ok: false, failure: failureOf(error), conversationId: id };
      }
    }

    /** Shows the messages the server holds; the unsent ones stay after them, in their order. */
    function showMessages(messages: ServerMessage[], extra: Partial<MessagesState> = {}): void {
      // A fresh list settles the messages awaiting their check: the server shows its own copy,
      // or they are unsent.
      for (const [key, check] of checking) {
        if (!isSaved(messages, check)) patch(key, { status: 'unsent' });
      }
      checking.clear();
      const { keys, messages: local } = get();
      const unsent = keys.flatMap((key) => {
        const item = local[key];
        return item?.status === 'unsent' ? [item] : [];
      });
      set({
        keys: [...messages.map((message) => message.id), ...unsent.map((item) => item.key)],
        messages: Object.fromEntries([
          ...messages.map((message): [string, ChatMessage] => [message.id, fromServer(message)]),
          ...unsent.map((item): [string, ChatMessage] => [item.key, item]),
        ]),
        loaded: true,
        error: null,
        errorCode: null,
        errorKind: null,
        ...extra,
      });
    }

    /**
     * `afterStream`: the end of a stream, or a retry refused with a 409, reads again. Its error stays on screen, and a read
     * overtaken by a send is done again later (`staleRead`).
     */
    async function read(afterStream = false): Promise<void> {
      const readGeneration = generation;
      const result = await fetchMessages();
      if (result === null) {
        if (afterStream && readGeneration === generation) staleRead = true;
        return;
      }
      if (!result.ok) {
        fail(result.failure, result.conversationId);
        return;
      }
      showMessages(
        result.messages,
        afterStream
          ? { error: get().error, errorCode: get().errorCode, errorKind: get().errorKind }
          : {},
      );
    }

    /**
     * After an `offline` failure: the server saves the message before its headers, so it may
     * hold it. The messages are read first; only a message the server lacks becomes `unsent`,
     * as does one whose read fails or is overtaken by another send. A read that lands first
     * settles it the same way (`showMessages`).
     */
    async function confirmUnsent(userKey: string, failure: ApiFailure): Promise<void> {
      const result = await fetchMessages();
      const check = checking.get(userKey);
      // Settled by another read, or another conversation opened.
      if (check === undefined) return;
      if (result?.ok !== true) {
        // The error of the send stays on screen.
        checking.delete(userKey);
        patch(userKey, { status: 'unsent' });
        return;
      }
      showMessages(
        result.messages,
        isSaved(result.messages, check)
          ? {}
          : { error: failureMessage(failure), errorKind: failure.kind },
      );
    }

    /**
     * Follows a reply stream into `target`: deltas gathered every `DELTA_FLUSH_MS`, `done`,
     * title, errors, and the end (`stopped`, `cut`, `error`). Starts the reply for the screen.
     */
    function follow(target: ReplyTarget, openStream: (handlers: StreamHandlers) => StreamControl) {
      const { conversationId, userKey, replyKey, previousStatus } = target;
      const followGeneration = generation;
      sends += 1;
      set({ replying: true, error: null, errorCode: null, errorKind: null });

      let started = false;
      let failed = false;
      let errorCode: StreamErrorCode | null = null;
      /** Every delta so far: it replaces the text of the bubble once it holds a visible one. */
      let received = '';
      /** Every source of the reply so far, numbered as the model cites them (`sources` event). */
      let sources: readonly ReplySource[] = [];
      /**
       * The tool steps of this reply. `null` for a retry until its first step or its first visible
       * text: the steps of the old reply stay until then, like its text.
       */
      let steps: readonly ActivityStep[] | null = previousStatus === null ? [] : null;
      /** A retry: the steps of the old reply, which come back with its text if it ends before. */
      const previousSteps = get().messages[replyKey]?.activity ?? [];
      let flushTimer: unknown = null;
      const current = () => followGeneration === generation;
      const visible = () => VISIBLE.test(received);

      /** Gathers what comes until the next flush: longer once the text must be renumbered. */
      function scheduleFlush(): void {
        flushTimer ??= deps.timers.setTimeout(
          flush,
          sources.length > 0 ? SOURCES_FLUSH_MS : DELTA_FLUSH_MS,
        );
      }

      /**
       * Shows the text received so far. With sources, it is renumbered and only the sources it
       * cites are kept (`renumberCitations`), as the server saves them when the reply stops.
       */
      function flush(): void {
        deps.timers.clearTimeout(flushTimer);
        flushTimer = null;
        if (!visible()) return;
        const reply = get().messages[replyKey];
        if (reply === undefined) return;
        const cited =
          sources.length > 0 ? renumberCitations(received, sources) : { text: received, sources };
        // A retry: its first visible text replaces the old one, its steps too, and the reply is
        // streaming.
        const retrying = reply.status === 'retrying';
        if (retrying) steps ??= [];
        const shownSources = reply.sources ?? [];
        const unchangedSources = sameSources(shownSources, cited.sources);
        if (!retrying && unchangedSources && reply.content === cited.text) return;
        // The same list as shown keeps its array: the pill of the sources does not render again.
        const next = withSources(
          reply,
          cited.text,
          unchangedSources ? shownSources : cited.sources,
        );
        set({
          messages: {
            ...get().messages,
            [replyKey]: retrying
              ? { ...withActivity(next, steps ?? []), status: 'streaming' }
              : next,
          },
        });
      }

      /** Shows the steps of this reply: called once it owns them (`steps` is not `null`). */
      function showSteps(next: readonly ActivityStep[]): void {
        steps = next;
        const reply = get().messages[replyKey];
        if (reply === undefined) return;
        set({ messages: { ...get().messages, [replyKey]: withActivity(reply, next) } });
      }

      /** At the end of the stream, a step without its result was cut short. */
      function cancelRunning(): void {
        if (steps?.some((step) => step.state === 'running') !== true) return;
        showSteps(
          steps.map((step) => (step.state === 'running' ? { ...step, state: 'cancelled' } : step)),
        );
      }

      /**
       * Shows an action of the reply at once, as its memory events: the server saved it with the
       * reply, which keeps it even if it stops or is tried again.
       */
      function showAction(action: Action): void {
        const reply = get().messages[replyKey];
        if (reply === undefined) return;
        set({
          messages: {
            ...get().messages,
            [replyKey]: withActions(reply, addAction(reply.actions ?? [], action)),
          },
        });
      }

      /** The reply is over for the user: the send button comes back. */
      function release(): void {
        if (active !== control) return;
        active = null;
        set({ replying: false });
      }

      // `open` stops the reply in progress, and a stopped stream reports nothing but `onEnd`;
      // a stream left during its title phase reports only `onTitle` and `onEnd`. These two are
      // the only handlers that can run after another conversation opened.
      const control = openStream({
        onStart({ userMessageId, assistantMessageId }) {
          started = true;
          deps.onSuccess?.();
          if (userKey !== null) patch(userKey, { id: userMessageId });
          patch(replyKey, { id: assistantMessageId });
        },
        onDelta(chunk) {
          received += chunk;
          scheduleFlush();
        },
        onSources(list) {
          sources = list;
          scheduleFlush();
        },
        onMemory(event) {
          // Shown at once: the server saved it with the reply, which keeps it even if it stops
          // or is tried again.
          const reply = get().messages[replyKey];
          if (reply === undefined) return;
          set({
            messages: {
              ...get().messages,
              [replyKey]: withMemory(reply, addMemoryEvent(reply.memory ?? [], event)),
            },
          });
        },
        onActionProposed(action) {
          showAction(action);
        },
        onActionDecided(action) {
          showAction(action);
        },
        onToolStart({ toolCallId, tool, label }) {
          const known = steps ?? [];
          if (known.length >= MAX_TOOL_CALLS_PER_REPLY) return;
          if (known.some((step) => step.toolCallId === toolCallId)) return;
          showSteps([
            ...known,
            { toolCallId, ...(tool !== undefined && { tool }), label, state: 'running' },
          ]);
        },
        onToolResult({ toolCallId, label, state = 'done' }) {
          const index =
            steps?.findIndex(
              (step) => step.toolCallId === toolCallId && step.state === 'running',
            ) ?? -1;
          const step = steps?.[index];
          if (steps === null || step === undefined) return;
          showSteps(steps.with(index, { ...step, label, state }));
        },
        onDone() {
          flush();
          cancelRunning();
          patch(replyKey, { status: 'complete' });
          release();
          if (staleRead) {
            staleRead = false;
            void read(true);
          }
        },
        onTitle(title) {
          deps.onTitle?.(conversationId, title);
        },
        onError({ code, message }) {
          errorCode = code;
          set({ error: message, errorCode: code, errorKind: null });
        },
        onFailure(failure) {
          failed = true;
          target.onFailure(failure);
        },
        onEnd(reason) {
          if (!current()) {
            deps.timers.clearTimeout(flushTimer);
            return;
          }
          flush();
          cancelRunning();
          release();
          if (reason === 'done' || failed) return;
          if (previousStatus !== null && !visible()) {
            // A retry with no visible text yet: the server kept the reply as it was, its steps
            // included, even after a tool of the retry started.
            const reply = get().messages[replyKey];
            if (reply !== undefined) {
              set({
                messages: {
                  ...get().messages,
                  [replyKey]: { ...withActivity(reply, previousSteps), status: previousStatus },
                },
              });
            }
          } else if (reason === 'stopped' && !started) {
            remove(replyKey);
          } else {
            // As saved by the server: only `interrupted` keeps a reply interrupted.
            const failedReply = reason === 'error' && errorCode !== 'interrupted';
            patch(replyKey, { status: failedReply ? 'error' : 'interrupted' });
          }
          // Read what the server holds: a message stopped before `start` may be saved, a cut
          // may have saved more than what arrived here, and a retry that failed kept its row.
          if (
            !started ||
            reason === 'cut' ||
            (reason === 'error' && previousStatus !== null) ||
            staleRead
          ) {
            staleRead = false;
            void read(true);
          }
        },
      });
      active = control;
    }

    /**
     * Leaves the open conversation for `conversationId` (`null`: none): stops the reply in
     * progress and empties the screen. The answers and stream events of the conversation left
     * are ignored from now on. `loaded` for a conversation known to be empty (just created here).
     */
    function leave(conversationId: string | null, loaded = false): void {
      generation += 1;
      checking.clear();
      staleRead = false;
      const previous = active;
      active = null;
      set({
        conversationId,
        keys: [],
        messages: {},
        loaded,
        replying: false,
        error: null,
        errorCode: null,
        errorKind: null,
      });
      previous?.stop();
    }

    function sendText(conversationId: string, text: string): void {
      localCount += 1;
      const userKey = `local-user-${String(localCount)}`;
      const replyKey = `local-reply-${String(localCount)}`;
      const knownIds: ReadonlySet<string> = new Set(
        Object.values(get().messages).flatMap((item) => (item.id === null ? [] : [item.id])),
      );
      set({
        keys: [...get().keys, userKey, replyKey],
        messages: {
          ...get().messages,
          [userKey]: { key: userKey, id: null, role: 'user', content: text, status: 'complete' },
          [replyKey]: {
            key: replyKey,
            id: null,
            role: 'assistant',
            content: '',
            status: 'streaming',
          },
        },
      });
      follow(
        {
          conversationId,
          userKey,
          replyKey,
          previousStatus: null,
          onFailure(failure) {
            remove(replyKey);
            fail(failure, conversationId);
            if (failure.kind === 'offline') {
              checking.set(userKey, { text, knownIds });
              void confirmUnsent(userKey, failure);
            } else {
              patch(userKey, { status: 'unsent' });
            }
          },
        },
        (handlers) => sendMessage(deps.stream, conversationId, text, handlers),
      );
    }

    return {
      conversationId: null,
      keys: [],
      messages: {},
      loaded: false,
      replying: false,
      error: null,
      errorCode: null,
      errorKind: null,

      open(conversationId) {
        const state = get();
        if (conversationId === state.conversationId && state.loaded) {
          // The conversation on screen, opened again (back from Réglages): nothing is reset and
          // a reply in progress goes on. Outside a reply, its messages are read again.
          return state.replying ? Promise.resolve() : read();
        }
        leave(conversationId);
        return read();
      },

      reload() {
        // Like `open`: the reply in progress is not read over.
        if (get().replying) return Promise.resolve();
        return read();
      },

      sendFirst(conversationId, content) {
        const parsed = createMessageRequestSchema.safeParse({ content });
        if (!parsed.success) return false;
        // Created here a moment ago: it has no messages to read.
        leave(conversationId, true);
        sendText(conversationId, parsed.data.content);
        return true;
      },

      send(content) {
        const { conversationId } = get();
        const parsed = createMessageRequestSchema.safeParse({ content });
        if (conversationId === null || !canSend() || !parsed.success) return false;
        sendText(conversationId, parsed.data.content);
        return true;
      },

      resend(key) {
        const { conversationId, messages } = get();
        const message = messages[key];
        if (conversationId === null || !canSend() || message?.status !== 'unsent') return false;
        remove(key);
        sendText(conversationId, message.content);
        return true;
      },

      retry() {
        const state = get();
        const { conversationId, messages } = state;
        const key = retryableReply(state);
        const last = key === null ? undefined : messages[key];
        if (conversationId === null || !canSend() || last === undefined) return false;
        const previousStatus = last.status;
        // A step of the old reply still running (read while it was coming) ran for nothing: it
        // must not show as the tool at work of the retry.
        set({
          messages: {
            ...messages,
            [last.key]: {
              ...withActivity(
                last,
                (last.activity ?? []).map((step) =>
                  step.state === 'running' ? { ...step, state: 'cancelled' } : step,
                ),
              ),
              status: 'retrying',
            },
          },
        });
        follow(
          {
            conversationId,
            userKey: null,
            replyKey: last.key,
            previousStatus,
            onFailure(failure) {
              patch(last.key, { status: previousStatus });
              fail(failure, conversationId);
              // 409: a reply is under way, or done elsewhere (« Rien à réessayer. »). The messages
              // are read again to show where the server is; its error stays on screen.
              if (failure.kind === 'server' && failure.status === 409) void read(true);
            },
          },
          (handlers) => retryLastReply(deps.stream, conversationId, handlers),
        );
        return true;
      },

      stop() {
        active?.stop();
      },

      reset() {
        leave(null);
      },

      applyMemoryEvents(events) {
        const byId = new Map(events.map((event) => [event.id, event]));
        changeMemory((event) => byId.get(event.id) ?? event);
      },

      markMemoryCorrected(factId, { text, origin }) {
        changeMemory((event) =>
          event.factId === factId
            ? { ...event, trace: { kind: 'corrected', text, origin } }
            : event,
        );
      },

      markMemoryDeleted(factId, text) {
        changeMemory((event) => {
          if (event.factId === factId) return { ...event, trace: { kind: 'deleted', text } };
          return event.kind === 'forgotten' && event.replacedBy === factId ? null : event;
        });
      },

      applyAction(action) {
        const { messages } = get();
        const item = Object.values(messages).find(
          (known) => known.actions?.some(({ id }) => id === action.id) === true,
        );
        if (item === undefined) return;
        set({
          messages: {
            ...messages,
            [item.key]: withActions(item, addAction(item.actions ?? [], action)),
          },
        });
      },

      async refreshActions() {
        const id = get().conversationId;
        if (id === null) return;
        const readGeneration = generation;
        let read: ServerMessage[];
        try {
          read = await deps.api.listMessages(id);
        } catch {
          return;
        }
        if (readGeneration !== generation) return;
        const byId = new Map(read.map((message) => [message.id, message.actions ?? []]));
        const { messages } = get();
        const changed = Object.values(messages).flatMap((item): [string, ChatMessage][] => {
          const actions = item.id === null ? undefined : byId.get(item.id);
          if (actions === undefined) return [];
          if (actions.length === 0 && item.actions === undefined) return [];
          return [[item.key, withActions(item, actions)]];
        });
        if (changed.length > 0) set({ messages: { ...messages, ...Object.fromEntries(changed) } });
      },
    };
  });
}

/** The app's message store: its titles, failures and successes go to the conversation list. */
export const useMessageStore = createMessageStore({
  api,
  stream: streamDeps,
  timers: systemTimers,
  onTitle(conversationId, title) {
    useConversationStore.getState().applyTitle(conversationId, title);
  },
  onFailure(failure, conversationId) {
    useConversationStore.getState().reportFailure(failure, conversationId);
  },
  onSuccess() {
    useConversationStore.getState().reportSuccess();
  },
});

/** One message, by key: the cell re-renders only when this message changes. */
export function useChatMessage(key: string): ChatMessage | undefined {
  return useMessageStore((state) => state.messages[key]);
}
