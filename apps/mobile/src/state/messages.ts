import {
  createMessageRequestSchema,
  type Message,
  type MessageRole,
  type MessageStatus,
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

/**
 * `streaming` while the reply arrives; `unsent` for a message of the user the server did not
 * get; otherwise the status the server saved.
 */
export type ChatMessageStatus = MessageStatus | 'streaming' | 'unsent';

export interface ChatMessage {
  /** Stable list key: the server id for loaded messages, a local key for the ones sent here. */
  key: string;
  /** The server id, once known (`start` for a message sent here). */
  id: string | null;
  role: MessageRole;
  content: string;
  status: ChatMessageStatus;
}

/** A failure the screen answers by navigating: Réglages, or the most recent conversation. */
type ChatRedirect = 'unauthorized' | 'not_found';

interface MessagesState {
  /** The open conversation. */
  conversationId: string | null;
  /** Its title, `null` until it has one. */
  title: string | null;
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
  /** Set on `unauthorized` or `not_found`; the screen navigates, then calls `clearRedirect`. */
  redirect: ChatRedirect | null;
  /**
   * Opens a conversation: stops the reply in progress, then reads its messages and title. The
   * conversation already open is kept as is, its reply included, and only read again.
   */
  open(conversationId: string): Promise<void>;
  /** Reads the messages of the open conversation again. Unsent messages stay, at the end. */
  reload(): Promise<void>;
  /**
   * Sends a message (trimmed, validated by the shared schema) to the open conversation.
   * Returns `false`, sending nothing, when the text is empty or too long, the conversation is
   * not loaded yet, or a reply is coming.
   */
  send(content: string): boolean;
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
  clearRedirect(): void;
}

export type MessageStore = UseBoundStore<StoreApi<MessagesState>>;

export interface MessageStoreDeps {
  api: Pick<ApiClient, 'listConversations' | 'listMessages'>;
  stream: StreamDeps;
  timers: Timers;
}

/**
 * Deltas are gathered for this long before the text is updated: the streaming cell renders at
 * most this often, however small the chunks.
 */
export const DELTA_FLUSH_MS = 50;

/** Like the server, a reply counts as written from its first visible character on. */
const VISIBLE = /\S/;

function redirectFor(failure: ApiFailure): ChatRedirect | null {
  return failure.kind === 'unauthorized' || failure.kind === 'not_found' ? failure.kind : null;
}

function fromServer(message: Message): ChatMessage {
  return {
    key: message.id,
    id: message.id,
    role: message.role,
    content: message.content,
    status: message.status,
  };
}

/** The answer of a read still current: the messages (and the title, when asked), or a failure. */
type ReadResult =
  { ok: true; messages: Message[]; title?: string | null } | { ok: false; failure: ApiFailure };

/** The bubble a reply stream writes to. */
interface ReplyTarget {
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

    function fail(failure: ApiFailure): void {
      set({ error: failureMessage(failure), redirect: redirectFor(failure) });
    }

    /** Whether a send, a resend or a retry may start now. */
    function canSend(): boolean {
      const { conversationId, loaded, replying } = get();
      return conversationId !== null && loaded && !replying;
    }

    /**
     * Reads the messages; `withTitle` also reads the conversation list for the title. `null`
     * when the answer is out of date: another conversation opened, or a message was sent.
     */
    async function fetchMessages(withTitle: boolean): Promise<ReadResult | null> {
      const id = get().conversationId;
      if (id === null) return null;
      const readGeneration = generation;
      const readSends = sends;
      const outdated = () => readGeneration !== generation || readSends !== sends;
      try {
        const [messages, conversations] = await Promise.all([
          deps.api.listMessages(id),
          withTitle ? deps.api.listConversations() : undefined,
        ]);
        if (outdated()) return null;
        if (conversations === undefined) return { ok: true, messages };
        return {
          ok: true,
          messages,
          title: conversations.find((c) => c.id === id)?.title ?? null,
        };
      } catch (error) {
        return outdated() ? null : { ok: false, failure: failureOf(error) };
      }
    }

    /** Shows the messages the server holds; the unsent ones stay after them, in their order. */
    function showMessages(messages: Message[], extra: Partial<MessagesState> = {}): void {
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
        ...extra,
      });
    }

    /** `keepError`: the end of a stream reads again, and its error stays on screen. */
    async function read(withTitle: boolean, keepError = false): Promise<void> {
      const result = await fetchMessages(withTitle);
      if (result === null) return;
      if (!result.ok) {
        fail(result.failure);
        return;
      }
      showMessages(result.messages, {
        ...(result.title !== undefined && { title: result.title }),
        ...(keepError && { error: get().error }),
      });
    }

    /**
     * After an `offline` failure: the server saves the message before its headers, so it may
     * hold it. The messages are read first; only a message the server lacks becomes `unsent`,
     * as does one whose read fails or is overtaken by another send.
     */
    async function confirmUnsent(
      userKey: string,
      text: string,
      knownIds: ReadonlySet<string>,
      failure: ApiFailure,
    ): Promise<void> {
      const result = await fetchMessages(false);
      const saved =
        result?.ok === true &&
        result.messages.some((m) => m.role === 'user' && m.content === text && !knownIds.has(m.id));
      // Saved: the local message is not `unsent`, so the server's copy replaces it.
      if (!saved) patch(userKey, { status: 'unsent' });
      // A failed read leaves the error of the send on screen.
      if (result?.ok !== true) return;
      showMessages(result.messages, saved ? {} : { error: failureMessage(failure) });
    }

    /**
     * Follows a reply stream into `target`: deltas gathered every `DELTA_FLUSH_MS`, `done`,
     * title, errors, and the end (`stopped`, `cut`, `error`). Starts the reply for the screen.
     */
    function follow(target: ReplyTarget, openStream: (handlers: StreamHandlers) => StreamControl) {
      const { userKey, replyKey, previousStatus } = target;
      const followGeneration = generation;
      sends += 1;
      set({ replying: true, error: null });

      let started = false;
      let failed = false;
      /** Every delta so far: shown once it holds a visible character. */
      let received = '';
      /** Whether `received` replaced the text of the bubble. */
      let written = false;
      let flushTimer: unknown = null;
      const current = () => followGeneration === generation;

      function flush(): void {
        deps.timers.clearTimeout(flushTimer);
        flushTimer = null;
        if (!written && !VISIBLE.test(received)) return;
        written = true;
        if (get().messages[replyKey]?.content !== received) patch(replyKey, { content: received });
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
          if (userKey !== null) patch(userKey, { id: userMessageId });
          patch(replyKey, { id: assistantMessageId });
        },
        onDelta(chunk) {
          received += chunk;
          flushTimer ??= deps.timers.setTimeout(flush, DELTA_FLUSH_MS);
        },
        onDone() {
          flush();
          patch(replyKey, { status: 'complete' });
          release();
        },
        onTitle(title) {
          if (current()) set({ title });
        },
        onError({ message }) {
          set({ error: message });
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
          if (reason === 'done' || failed) return;
          if (previousStatus !== null && !written) {
            // A retry with no visible text yet: the server kept the reply as it was.
            patch(replyKey, { status: previousStatus });
          } else if (reason === 'stopped' && !started) {
            remove(replyKey);
          } else {
            patch(replyKey, { status: reason === 'error' && !written ? 'error' : 'interrupted' });
          }
          // Read what the server holds: a message stopped before `start` may be saved, a cut
          // may have saved more than what arrived here, and a retry that failed kept its row.
          if (!started || reason === 'cut' || (reason === 'error' && previousStatus !== null)) {
            void read(false, true);
          }
        },
      });
      active = control;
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
          userKey,
          replyKey,
          previousStatus: null,
          onFailure(failure) {
            remove(replyKey);
            fail(failure);
            if (failure.kind === 'offline') {
              void confirmUnsent(userKey, text, knownIds, failure);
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
      title: null,
      keys: [],
      messages: {},
      loaded: false,
      replying: false,
      error: null,
      redirect: null,

      open(conversationId) {
        const state = get();
        if (conversationId === state.conversationId && state.loaded) {
          // The conversation on screen, opened again (back from Réglages): nothing is reset and
          // a reply in progress goes on. Outside a reply, its messages are read again.
          return state.replying ? Promise.resolve() : read(true);
        }
        generation += 1;
        const previous = active;
        active = null;
        set({
          conversationId,
          title: null,
          keys: [],
          messages: {},
          loaded: false,
          replying: false,
          error: null,
          redirect: null,
        });
        previous?.stop();
        return read(true);
      },

      reload() {
        return read(!get().loaded);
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
        const { conversationId, keys, messages } = get();
        if (conversationId === null || !canSend()) return false;
        // The last message the server holds: unsent ones are local only.
        const last = keys
          .map((key) => messages[key])
          .findLast((item) => item !== undefined && item.status !== 'unsent');
        if (last?.role !== 'assistant') return false;
        const previousStatus = last.status;
        if (previousStatus !== 'error' && previousStatus !== 'interrupted') return false;
        patch(last.key, { status: 'streaming' });
        follow(
          {
            userKey: null,
            replyKey: last.key,
            previousStatus,
            onFailure(failure) {
              patch(last.key, { status: previousStatus });
              fail(failure);
            },
          },
          (handlers) => retryLastReply(deps.stream, conversationId, handlers),
        );
        return true;
      },

      stop() {
        active?.stop();
      },

      clearRedirect() {
        set({ redirect: null });
      },
    };
  });
}

/** The app's message store. */
export const useMessageStore = createMessageStore({
  api,
  stream: streamDeps,
  timers: systemTimers,
});

/** One message, by key: the cell re-renders only when this message changes. */
export function useChatMessage(key: string): ChatMessage | undefined {
  return useMessageStore((state) => state.messages[key]);
}
