import { renameConversationRequestSchema, type Conversation } from '@murphy/shared';
import type { AppStateStatus, EventSubscription } from 'react-native';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { api } from '../api';
import type { ApiClient } from '../api/client';
import { failureMessage, failureOf, type ApiFailure } from '../api/errors';

/**
 * What the app answers by navigating (root layout): Réglages, for a refused access code; the
 * opening screen, for a conversation deleted elsewhere, when it is the one on screen.
 */
type AppRedirect = { kind: 'unauthorized' } | { kind: 'not_found'; conversationId: string };

interface ConversationsState {
  /** Sorted like the server: the most recently updated first. */
  conversations: Conversation[];
  /** Whether the list has been read once. */
  loaded: boolean;
  /** The last error of a call made here, one line of French text. Cleared by the next success. */
  error: string | null;
  /** Set by `reportFailure`; the root layout navigates, then calls `clearRedirect`. */
  redirect: AppRedirect | null;
  /**
   * Reads the list. `true` once it is shown, also when a newer read showed it; `false` on a
   * failure. A read that started before a change made here (creation, title…) is done again.
   */
  refreshList(): Promise<boolean>;
  /**
   * Reads the list and the open conversation again (back to the foreground, menu opened). The
   * conversation is not read during a reply.
   */
  refresh(): Promise<void>;
  /** Creates a conversation, added to the list once the server answers; `null` on a failure. */
  create(): Promise<Conversation | null>;
  /**
   * Renames a conversation once the server answers. The title is trimmed and validated by the
   * shared schema: `false`, sending nothing, when it is empty or too long; `false` on a failure.
   */
  rename(id: string, title: string): Promise<boolean>;
  /** Deletes a conversation, removed from the list once the server answers; `false` on a failure. */
  remove(id: string): Promise<boolean>;
  /** A `title` event: renames the conversation, without reading the list nor moving it. */
  applyTitle(id: string, title: string): void;
  /**
   * Answers a failure of any call to the server, made here or elsewhere: `unauthorized` asks for
   * Réglages; `not_found` (about `conversationId`) asks for the opening screen and reads the list.
   */
  reportFailure(failure: ApiFailure, conversationId: string | null): void;
  clearRedirect(): void;
}

export type ConversationStore = UseBoundStore<StoreApi<ConversationsState>>;

export interface ConversationStoreDeps {
  api: Pick<
    ApiClient,
    'listConversations' | 'createConversation' | 'renameConversation' | 'deleteConversation'
  >;
  /** Reads the open conversation again; does nothing during a reply. */
  reloadOpen: () => Promise<void>;
}

/** How a conversation without a title is shown. */
const UNTITLED = 'Nouvelle discussion';

/** The name shown for a conversation: « Nouvelle discussion » until it has a title. */
export function displayTitle(conversation: Pick<Conversation, 'title'> | undefined): string {
  return conversation?.title ?? UNTITLED;
}

/** Descending order of two values, for `sort`. */
function descending<T extends number | string>(a: T, b: T): number {
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

/**
 * The server's order: `updatedAt`, then `createdAt`, then `id`, all descending. Dates are compared
 * as instants: two spellings of the same time (`…00Z`, `…00.000Z`) are equal.
 */
function serverOrder(a: Conversation, b: Conversation): number {
  return (
    descending(Date.parse(a.updatedAt), Date.parse(b.updatedAt)) ||
    descending(Date.parse(a.createdAt), Date.parse(b.createdAt)) ||
    descending(a.id, b.id)
  );
}

function sorted(conversations: Conversation[]): Conversation[] {
  return [...conversations].sort(serverOrder);
}

export function createConversationStore(deps: ConversationStoreDeps): ConversationStore {
  /** Bumped by each read of the list: only the latest read shows its answer. */
  let reads = 0;
  /** Bumped by each change made here: a read started before it is done again. */
  let changes = 0;
  /** The latest read of the list. */
  let latest: Promise<boolean> = Promise.resolve(true);

  return create<ConversationsState>()((set, get) => {
    /** Shows a list changed here. */
    function change(conversations: Conversation[]): void {
      changes += 1;
      set({ conversations: sorted(conversations), error: null });
    }

    function fail(error: unknown, conversationId: string | null): void {
      const failure = failureOf(error);
      set({ error: failureMessage(failure) });
      get().reportFailure(failure, conversationId);
    }

    async function readList(): Promise<boolean> {
      reads += 1;
      const read = reads;
      const seenChanges = changes;
      let conversations: Conversation[];
      try {
        conversations = await deps.api.listConversations();
      } catch (error) {
        if (read !== reads) return latest;
        fail(error, null);
        return false;
      }
      if (read !== reads) return latest;
      if (seenChanges !== changes) return get().refreshList();
      set({ conversations: sorted(conversations), loaded: true, error: null });
      return true;
    }

    return {
      conversations: [],
      loaded: false,
      error: null,
      redirect: null,

      refreshList() {
        latest = readList();
        return latest;
      },

      async refresh() {
        await Promise.all([get().refreshList(), deps.reloadOpen()]);
      },

      async create() {
        try {
          const conversation = await deps.api.createConversation();
          change([...get().conversations, conversation]);
          return conversation;
        } catch (error) {
          fail(error, null);
          return null;
        }
      },

      async rename(id, title) {
        const parsed = renameConversationRequestSchema.safeParse({ title });
        if (!parsed.success) return false;
        try {
          const renamed = await deps.api.renameConversation(id, parsed.data.title);
          change([...get().conversations.filter((c) => c.id !== id), renamed]);
          return true;
        } catch (error) {
          fail(error, id);
          return false;
        }
      },

      async remove(id) {
        try {
          await deps.api.deleteConversation(id);
          change(get().conversations.filter((c) => c.id !== id));
          return true;
        } catch (error) {
          fail(error, id);
          return false;
        }
      },

      applyTitle(id, title) {
        // Even when the conversation is not listed yet: a read in progress may predate the title.
        changes += 1;
        const { conversations } = get();
        if (!conversations.some((c) => c.id === id)) return;
        set({ conversations: conversations.map((c) => (c.id === id ? { ...c, title } : c)) });
      },

      reportFailure(failure, conversationId) {
        if (failure.kind === 'unauthorized') {
          set({ redirect: { kind: 'unauthorized' } });
        } else if (failure.kind === 'not_found' && conversationId !== null) {
          set({ redirect: { kind: 'not_found', conversationId } });
          void get().refreshList();
        }
      },

      clearRedirect() {
        set({ redirect: null });
      },
    };
  });
}

/** What `listenForeground` needs from React Native's `AppState`. */
export interface ForegroundSource {
  /** As React Native types it: unknown at times, hence not only an `AppStateStatus`. */
  currentState: string | null | undefined;
  addEventListener(
    type: 'change',
    listener: (state: AppStateStatus) => void,
  ): Pick<EventSubscription, 'remove'>;
}

/**
 * Calls `onForeground` each time the app comes back to the foreground: `active` after
 * `background` or `inactive`. Returns the function that stops listening.
 */
export function listenForeground(source: ForegroundSource, onForeground: () => void): () => void {
  let previous = source.currentState;
  const subscription = source.addEventListener('change', (state) => {
    const away = previous === 'background' || previous === 'inactive';
    previous = state;
    if (state === 'active' && away) onForeground();
  });
  return () => {
    subscription.remove();
  };
}

/** Reads the open conversation again: given by the message store, which reads this store too. */
let reloadOpenConversation: () => Promise<void> = () => Promise.resolve();

/** Lets `refresh` read the open conversation again (called once by the message store). */
export function setOpenConversationReload(reload: () => Promise<void>): void {
  reloadOpenConversation = reload;
}

/** The app's conversation list. */
export const useConversationStore = createConversationStore({
  api,
  reloadOpen: () => reloadOpenConversation(),
});
