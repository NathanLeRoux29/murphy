import {
  createMessageRequestSchema,
  type ActivityEntry,
  type ActivityState,
  type Message,
  type MessageRole,
  type MessageStatus,
  type StreamErrorCode,
} from '@murphy/shared';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { api, streamDeps } from '../api';
import type { ApiClient, Timers } from '../api/client';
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
 * A tool bubble: `running` until its result, then `done` with the label in the past tense, or
 * `cancelled` when the reply ended before the result. The label is the server's French text,
 * without « Murphy » (« regarde la météo à Villebidon »).
 */
export interface ToolActivity {
  kind: 'tool';
  /** Unique in its message: the tool call id during a reply, its position once read again. */
  key: string;
  label: string;
  state: ActivityState;
}

/**
 * What became of an action proposed during the reply: `pending` until `action-decided`, then
 * `approved` or `refused`; `cancelled` when the reply ended before the decision.
 */
type ActionDecision = 'pending' | 'approved' | 'refused' | 'cancelled';

/** An action Murphy asks to confirm (the confirmation card, plan B, task 10). */
interface ActionActivity {
  kind: 'action';
  /** The action id, which the decision is sent for. */
  key: string;
  title: string;
  detail: string;
  decision: ActionDecision;
}

/** One step of what Murphy did during a reply, in order. */
export type ActivityItem = ToolActivity | ActionActivity;

export interface ChatMessage {
  /** Stable list key: the server id for loaded messages, a local key for the ones sent here. */
  key: string;
  /** The server id, once known (`start` for a message sent here). */
  id: string | null;
  role: MessageRole;
  content: string;
  status: ChatMessageStatus;
  /** What Murphy did during this reply, in order. Absent when he did nothing but write. */
  activity?: readonly ActivityItem[] | undefined;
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

/** Like the server, a reply counts as written from its first visible character on. */
const VISIBLE = /\S/;

/** Whether an entry of the saved activity is a tool bubble: the other kinds carry a `kind`. */
function isToolEntry(entry: unknown): entry is ActivityEntry {
  return typeof entry === 'object' && entry !== null && !('kind' in entry);
}

/**
 * The tool bubbles of a saved message, in order. Entries of another kind (an action, or a kind
 * this version does not know) are left out. `undefined` when no bubble is left.
 */
export function activityFromServer(
  activity: Message['activity'],
): readonly ActivityItem[] | undefined {
  const items = (activity ?? []).flatMap((entry: unknown, index): ToolActivity[] =>
    isToolEntry(entry)
      ? [{ kind: 'tool', key: `tool-${String(index)}`, label: entry.label, state: entry.state }]
      : [],
  );
  return items.length === 0 ? undefined : items;
}

function fromServer(message: Message): ChatMessage {
  return {
    key: message.id,
    id: message.id,
    role: message.role,
    content: message.content,
    status: message.status,
    activity: activityFromServer(message.activity),
  };
}

/** At the end of a reply, a tool without result and an action without decision are cancelled. */
function settle(item: ActivityItem): ActivityItem {
  if (item.kind === 'tool')
    return item.state === 'running' ? { ...item, state: 'cancelled' } : item;
  return item.decision === 'pending' ? { ...item, decision: 'cancelled' } : item;
}

/** A message sent here whose request failed `offline`: the server may hold it or not. */
interface PendingCheck {
  text: string;
  /** The ids of the messages shown when it was sent. */
  knownIds: ReadonlySet<string>;
}

/** Whether the server saved it: its last message of the user is this text, and a new one. */
function isSaved(messages: Message[], check: PendingCheck): boolean {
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
  { ok: true; messages: Message[] } | { ok: false; failure: ApiFailure; conversationId: string };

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
    function showMessages(messages: Message[], extra: Partial<MessagesState> = {}): void {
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
      let flushTimer: unknown = null;
      /** What Murphy did during this reply, in order. */
      let activity: ActivityItem[] = [];
      /** The activity of the reply a retry generates again: it comes back if the retry ends early. */
      const previousActivity = get().messages[replyKey]?.activity;
      const current = () => followGeneration === generation;
      const visible = () => VISIBLE.test(received);

      /**
       * Shows the activity of this reply. Called only once the reply did something (a tool, an
       * action, or its first visible text): until then, a retry keeps the old activity.
       */
      function showActivity(): void {
        patch(replyKey, { activity: activity.length === 0 ? undefined : activity });
      }

      /**
       * The reply is over: no event closes a tool or an action it did not finish, and the server
       * saves them cancelled.
       */
      function settleActivity(): void {
        const settled = activity.map(settle);
        // Nothing left open (or `onDone` settled it already): the cell does not render again.
        if (settled.every((item, index) => item === activity[index])) return;
        activity = settled;
        showActivity();
      }

      /** Adds `item`, or replaces the item with the same key, in place. */
      function record(item: ActivityItem): void {
        const index = activity.findIndex((other) => other.key === item.key);
        activity =
          index === -1
            ? [...activity, item]
            : activity.map((other, position) => (position === index ? item : other));
        showActivity();
      }

      function flush(): void {
        deps.timers.clearTimeout(flushTimer);
        flushTimer = null;
        if (!visible()) return;
        const reply = get().messages[replyKey];
        // A retry: its first visible text replaces the old one, and the reply is streaming.
        if (reply?.status === 'retrying') {
          patch(replyKey, { content: received, status: 'streaming' });
          showActivity();
        } else if (reply?.content !== received) patch(replyKey, { content: received });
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
          flushTimer ??= deps.timers.setTimeout(flush, DELTA_FLUSH_MS);
        },
        onDone() {
          flush();
          settleActivity();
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
        onToolStart({ toolCallId, label }) {
          record({ kind: 'tool', key: toolCallId, label, state: 'running' });
        },
        onToolResult({ toolCallId, label }) {
          record({ kind: 'tool', key: toolCallId, label, state: 'done' });
        },
        onActionProposed({ actionId, title, detail }) {
          record({ kind: 'action', key: actionId, title, detail, decision: 'pending' });
        },
        onActionDecided({ actionId, approved }) {
          const proposed = activity.find((item) => item.kind === 'action' && item.key === actionId);
          if (proposed?.kind !== 'action') return;
          record({ ...proposed, decision: approved ? 'approved' : 'refused' });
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
          release();
          settleActivity();
          if (reason === 'done' || failed) return;
          if (previousStatus !== null && !visible()) {
            // A retry with no visible text yet: the server kept the reply as it was.
            patch(replyKey, { status: previousStatus, activity: previousActivity });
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
        patch(last.key, { status: 'retrying' });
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
