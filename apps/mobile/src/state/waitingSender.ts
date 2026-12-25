import type { Conversation } from '@murphy/shared';

import { api, streamDeps } from '../api';
import { failureOf, type ApiFailure } from '../api/errors';
import { sendMessage, type StreamControl, type StreamHandlers } from '../api/stream';
import {
  chatOutbox,
  NEW_DISCUSSIONS,
  savedWaiting,
  type ChatOutbox,
  type HeldMessage,
  type WaitingMessage,
} from './chatOutbox';
import { useConversationStore, type ActionResult } from './conversations';
import { useMessageStore } from './messages';

/**
 * The messages to Murphy written without the network, sent once it is back (#463, part D) — at
 * the opening of the app, back to the foreground, and when the server is found again — for the
 * conversations not on screen: the open one sends its own (`messages.ts`). Each conversation in
 * the order its messages were written, each message once the reply to the one before is over; one
 * the server already holds is not sent again (`savedWaiting`). The discussions asked without the
 * network (« Remplacer un exercice ») are created first, their message then sent likewise.
 */

export interface WaitingSenderDeps {
  outbox: ChatOutbox;
  listMessages(conversationId: string): Promise<readonly HeldMessage[]>;
  /** Creates a conversation, the list told (`conversations.ts`). */
  createConversation(): Promise<ActionResult<Conversation>>;
  send(
    conversationId: string,
    text: string,
    handlers: StreamHandlers,
    options?: { spoken?: boolean },
  ): StreamControl;
  /** The conversation on screen, which sends its own messages; `null` for none. */
  openConversation(): string | null;
  /** Messages of this conversation left, or it opened meanwhile: the screens read it again. */
  afterSent(conversationId: string): void;
  /** A title a reply brought. */
  onTitle?(conversationId: string, title: string): void;
}

/** How a send ended: the server holds the message, it is out of reach, or it refused it. */
type Outcome = 'sent' | 'offline' | 'refused';

const nothing = () => undefined;

export function createWaitingSender(deps: WaitingSenderDeps): () => Promise<void> {
  const { outbox } = deps;
  /** The pass under way; asked again meanwhile, another one follows it. */
  let running: Promise<void> | null = null;
  /** The passes asked: one asked during a pass makes another one follow it. */
  let asked = 0;

  /** Sends one message, until the end of its reply: the server takes no other one meanwhile. */
  async function sendOne(conversationId: string, one: WaitingMessage): Promise<Outcome> {
    // Kept before it goes: a copy the server makes of this send is no copy from elsewhere.
    await outbox.add(conversationId, { ...one, triedAt: new Date().toISOString() });
    return new Promise((resolve) => {
      let taken: Promise<void> | null = null;
      let failure: ApiFailure | null = null;
      deps.send(
        conversationId,
        one.text,
        {
          onStart() {
            // Held by the server: it leaves the phone at once.
            taken = outbox.remove(conversationId, one.id);
          },
          onDelta: nothing,
          onDone: nothing,
          onTitle(title) {
            deps.onTitle?.(conversationId, title);
          },
          onError: nothing,
          onFailure(reason) {
            failure = reason;
          },
          onEnd() {
            const outcome: Outcome =
              taken !== null ? 'sent' : failure?.kind === 'offline' ? 'offline' : 'refused';
            void (taken ?? Promise.resolve()).then(() => {
              resolve(outcome);
            });
          },
        },
        one.spoken === true ? { spoken: true } : {},
      );
    });
  }

  /**
   * Sends the messages waiting in a conversation that is not on screen, holding it meanwhile.
   * `offline` when the server is out of reach: the pass stops there.
   */
  async function sendConversation(conversationId: string): Promise<'offline' | 'done'> {
    if (deps.openConversation() === conversationId || !outbox.hold(conversationId)) return 'done';
    let sent = false;
    try {
      const waiting = await outbox.list(conversationId);
      let messages: readonly HeldMessage[];
      try {
        messages = await deps.listMessages(conversationId);
      } catch (error) {
        return failureOf(error).kind === 'offline' ? 'offline' : 'done';
      }
      const saved = savedWaiting(messages, waiting, new Set());
      for (const id of saved) await outbox.remove(conversationId, id);
      for (const one of waiting.filter(({ id }) => !saved.has(id))) {
        // Opened meanwhile: its screen sends the rest.
        if (deps.openConversation() === conversationId) break;
        const outcome = await sendOne(conversationId, one);
        if (outcome === 'offline') return 'offline';
        // Refused: it waits for the screen of its conversation, which says why.
        if (outcome === 'refused') break;
        sent = true;
      }
      return 'done';
    } finally {
      outbox.release(conversationId);
      if (sent || deps.openConversation() === conversationId) deps.afterSent(conversationId);
    }
  }

  async function pass(): Promise<void> {
    for (const one of await outbox.list(NEW_DISCUSSIONS)) {
      const created = await deps.createConversation();
      if (!created.ok) {
        if (created.failure?.kind === 'offline') return;
        break;
      }
      // A new conversation: its message waits there, sent below.
      await outbox.add(created.value.id, { ...one, afterId: null });
      await outbox.remove(NEW_DISCUSSIONS, one.id);
    }
    for (const conversationId of await outbox.conversations()) {
      if ((await sendConversation(conversationId)) === 'offline') return;
    }
  }

  return () => {
    if (running !== null) {
      asked += 1;
      return running;
    }
    running = (async () => {
      let answered: number;
      do {
        answered = asked;
        await pass();
      } while (answered !== asked);
    })().finally(() => {
      running = null;
    });
    return running;
  };
}

/** The app's sender of the messages waiting, never throwing: a failure waits for the next call. */
const appSender = createWaitingSender({
  outbox: chatOutbox,
  listMessages: (conversationId) => api.listMessages(conversationId),
  createConversation: () => useConversationStore.getState().create(),
  send: (conversationId, text, handlers, options) =>
    sendMessage(streamDeps, conversationId, text, handlers, [], [], options),
  openConversation: () => useMessageStore.getState().conversationId,
  afterSent(conversationId) {
    void useConversationStore.getState().refreshList();
    const messages = useMessageStore.getState();
    if (messages.conversationId === conversationId) void messages.reload();
  },
  onTitle(conversationId, title) {
    useConversationStore.getState().applyTitle(conversationId, title);
  },
});

export function sendWaitingMessages(): Promise<void> {
  return appSender().catch(nothing);
}
