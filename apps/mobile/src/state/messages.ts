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
import { sendMessage, type StreamControl, type StreamDeps } from '../api/stream';
import { systemTimers } from '../api/timers';

/** `streaming` while the reply arrives; then the status the server saved. */
export type ChatMessageStatus = MessageStatus | 'streaming';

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
  /** Reads the messages of the open conversation again. */
  reload(): Promise<void>;
  /**
   * Sends a message (trimmed, validated by the shared schema) to the open conversation.
   * Returns `false`, sending nothing, when the text is empty or too long, the conversation is
   * not loaded yet, or a reply is coming.
   */
  send(content: string): boolean;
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

export function createMessageStore(deps: MessageStoreDeps): MessageStore {
  /** Bumped by `open`: the answers and stream events of a conversation left since are ignored. */
  let generation = 0;
  let localCount = 0;
  /** The stream of the reply in progress, until `done` or its end. */
  let active: StreamControl | null = null;
  /**
   * Bumped by each send (and by each retry, task 12b): a read started before it describes an
   * older conversation, so its answer and its error are both ignored.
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

    /** Reads the messages; `withTitle` also reads the conversation list for the title. */
    async function read(withTitle: boolean): Promise<void> {
      const id = get().conversationId;
      if (id === null) return;
      const readGeneration = generation;
      const readSends = sends;
      const outdated = () => readGeneration !== generation || readSends !== sends;
      try {
        const [messages, conversations] = await Promise.all([
          deps.api.listMessages(id),
          withTitle ? deps.api.listConversations() : undefined,
        ]);
        // Another conversation opened, or a message was sent: the answer is out of date.
        if (outdated()) return;
        set({
          keys: messages.map((message) => message.id),
          messages: Object.fromEntries(messages.map((m) => [m.id, fromServer(m)])),
          loaded: true,
          error: null,
          ...(conversations && {
            title: conversations.find((c) => c.id === id)?.title ?? null,
          }),
        });
      } catch (error) {
        if (!outdated()) fail(failureOf(error));
      }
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
        const { conversationId, loaded, replying } = get();
        const parsed = createMessageRequestSchema.safeParse({ content });
        if (conversationId === null || !loaded || replying || !parsed.success) return false;
        const text = parsed.data.content;
        const sendGeneration = generation;
        sends += 1;
        localCount += 1;
        const userKey = `local-user-${String(localCount)}`;
        const replyKey = `local-reply-${String(localCount)}`;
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
          replying: true,
          error: null,
        });

        let started = false;
        let pending = '';
        let flushTimer: unknown = null;
        const current = () => sendGeneration === generation;

        function flush(): void {
          deps.timers.clearTimeout(flushTimer);
          flushTimer = null;
          if (pending === '') return;
          const text = (get().messages[replyKey]?.content ?? '') + pending;
          pending = '';
          patch(replyKey, { content: text });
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
        const control: StreamControl = sendMessage(deps.stream, conversationId, text, {
          onStart({ userMessageId, assistantMessageId }) {
            started = true;
            patch(userKey, { id: userMessageId });
            patch(replyKey, { id: assistantMessageId });
          },
          onDelta(chunk) {
            pending += chunk;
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
            flush();
            const partial = (get().messages[replyKey]?.content ?? '') !== '';
            patch(replyKey, { status: partial ? 'interrupted' : 'error' });
            set({ error: message });
          },
          onFailure(failure) {
            remove(replyKey);
            fail(failure);
          },
          onEnd(reason) {
            if (!current()) {
              deps.timers.clearTimeout(flushTimer);
              return;
            }
            flush();
            release();
            if (reason === 'stopped' && !started) {
              // The server may have saved the message already: read what it holds.
              remove(replyKey);
              void read(false);
            } else if (reason === 'stopped' || reason === 'cut') {
              patch(replyKey, { status: 'interrupted' });
              // A cut stream may have saved more than what arrived here.
              if (reason === 'cut') void read(false);
            }
          },
        });
        active = control;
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
