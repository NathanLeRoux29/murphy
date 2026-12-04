import {
  MAX_TITLE_LENGTH,
  renameConversationRequestSchema,
  type Conversation,
} from '@murphy/shared';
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

/**
 * The outcome of a call made here, for the screen that asked: the value, or the failure and its
 * French message. `failure` is `null` for a request refused here, before reaching the server.
 */
export type ActionResult<T> = { ok: true; value: T } | ActionFailure;

interface ActionFailure {
  ok: false;
  failure: ApiFailure | null;
  message: string;
}

/** Whether the server could be reached the last time: `offline` until a call succeeds again. */
type Connectivity = 'online' | 'offline';

interface ConversationsState {
  /** Sorted like the server: the most recently updated first. */
  conversations: Conversation[];
  /** Whether the list has been read once. */
  loaded: boolean;
  /**
   * Why the last read of the list failed, one line of French text; cleared by the next read that
   * succeeds. The other calls give their failure to the screen that asked (`ActionResult`).
   */
  error: string | null;
  /** Set by `reportFailure`; the root layout navigates, then calls `clearRedirect`. */
  redirect: AppRedirect | null;
  /** From the calls of the whole app (`reportFailure`, `reportSuccess`), for the offline banner. */
  connectivity: Connectivity;
  /**
   * Reads the list, and gives it once shown. A request made while a read is under way, with no
   * change made here since it started, shares that read. A read overtaken by a newer one gives
   * the newer one's outcome; a read that started before a change made here (creation, title…) is
   * done again.
   */
  refreshList(): Promise<ActionResult<Conversation[]>>;
  /** Creates a conversation, added to the list once the server answers. */
  create(): Promise<ActionResult<Conversation>>;
  /**
   * Renames a conversation once the server answers. The title is trimmed and validated by the
   * shared schema: refused here, sending nothing, when it is empty or too long.
   */
  rename(id: string, title: string): Promise<ActionResult<Conversation>>;
  /** Deletes a conversation, removed from the list once the server answers. */
  remove(id: string): Promise<ActionResult<null>>;
  /**
   * A `title` event: names a conversation that has no title yet, without reading the list nor
   * moving it. The server sends it only for a conversation without a title: one renamed meanwhile
   * keeps its name.
   */
  applyTitle(id: string, title: string): void;
  /**
   * Answers a failure of any call to the server, made here or elsewhere: `offline` marks the
   * server unreachable, and any other failure but `invalid-response` reachable again;
   * `unauthorized` asks for Réglages; `not_found` (about `conversationId`) asks for the opening
   * screen and reads the list.
   */
  reportFailure(failure: ApiFailure, conversationId: string | null): void;
  /** A call to the server succeeded, here or elsewhere: the server is reachable. */
  reportSuccess(): void;
  clearRedirect(): void;
}

export type ConversationStore = UseBoundStore<StoreApi<ConversationsState>>;

export interface ConversationStoreDeps {
  api: Pick<
    ApiClient,
    'listConversations' | 'createConversation' | 'renameConversation' | 'deleteConversation'
  >;
}

/** The server's message for the same title (`400 invalid_request`). */
const INVALID_TITLE_MESSAGE = `Le titre doit contenir entre 1 et ${String(MAX_TITLE_LENGTH)} caractères.`;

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
  /** The outcome of the latest read of the list. */
  let latest: Promise<ActionResult<Conversation[]>> = Promise.resolve({ ok: true, value: [] });
  /**
   * The read under way and the changes made here when it started: shared until it ends. The API
   * client's timeout ends every read.
   */
  let inFlight: { read: number; changes: number; outcome: typeof latest } | null = null;

  return create<ConversationsState>()((set, get) => {
    /** Shows a list changed here, after a call that succeeded. */
    function change(conversations: Conversation[]): void {
      changes += 1;
      set({ conversations: sorted(conversations) });
      get().reportSuccess();
    }

    /** Reports the failure of a call made here, and gives it to the screen that asked. */
    function fail(error: unknown, conversationId: string | null): ActionFailure {
      const failure = failureOf(error);
      get().reportFailure(failure, conversationId);
      return { ok: false, failure, message: failureMessage(failure) };
    }

    async function readList(
      read: number,
      seenChanges: number,
    ): Promise<ActionResult<Conversation[]>> {
      let conversations: Conversation[] | null = null;
      let failed: unknown = null;
      try {
        conversations = await deps.api.listConversations();
      } catch (error) {
        failed = error;
      }
      if (inFlight?.read === read) inFlight = null;
      if (read !== reads) return latest;
      if (conversations === null) {
        const outcome = fail(failed, null);
        set({ error: outcome.message });
        return outcome;
      }
      if (seenChanges !== changes) return get().refreshList();
      set({ conversations: sorted(conversations), loaded: true, error: null });
      get().reportSuccess();
      return { ok: true, value: get().conversations };
    }

    return {
      conversations: [],
      loaded: false,
      error: null,
      redirect: null,
      connectivity: 'online',

      refreshList() {
        if (inFlight?.changes === changes) return inFlight.outcome;
        reads += 1;
        latest = readList(reads, changes);
        inFlight = { read: reads, changes, outcome: latest };
        return latest;
      },

      async create() {
        try {
          const conversation = await deps.api.createConversation();
          change([...get().conversations, conversation]);
          return { ok: true, value: conversation };
        } catch (error) {
          return fail(error, null);
        }
      },

      async rename(id, title) {
        const parsed = renameConversationRequestSchema.safeParse({ title });
        if (!parsed.success) return { ok: false, failure: null, message: INVALID_TITLE_MESSAGE };
        try {
          const renamed = await deps.api.renameConversation(id, parsed.data.title);
          change([...get().conversations.filter((c) => c.id !== id), renamed]);
          return { ok: true, value: renamed };
        } catch (error) {
          return fail(error, id);
        }
      },

      async remove(id) {
        try {
          await deps.api.deleteConversation(id);
          change(get().conversations.filter((c) => c.id !== id));
          return { ok: true, value: null };
        } catch (error) {
          return fail(error, id);
        }
      },

      applyTitle(id, title) {
        // Even when the conversation is not listed yet: a read in progress may predate the title.
        changes += 1;
        const { conversations } = get();
        if (!conversations.some((c) => c.id === id && c.title === null)) return;
        set({ conversations: conversations.map((c) => (c.id === id ? { ...c, title } : c)) });
      },

      reportFailure(failure, conversationId) {
        if (failure.kind === 'offline') {
          set({ connectivity: 'offline' });
          return;
        }
        // The server answered. An unreadable answer may come from something else (a Wi-Fi login
        // page): it proves nothing.
        if (failure.kind !== 'invalid-response') get().reportSuccess();
        if (failure.kind === 'unauthorized') {
          set({ redirect: { kind: 'unauthorized' } });
        } else if (failure.kind === 'not_found' && conversationId !== null) {
          set({ redirect: { kind: 'not_found', conversationId } });
          void get().refreshList();
        }
      },

      reportSuccess() {
        set({ connectivity: 'online' });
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
 * Calls `onForeground` each time the app comes back from the background: `active` after
 * `background`, directly or through `inactive`. `inactive` alone (iOS control centre, Face ID)
 * does not count. `onBackground`, once each time it goes to the background. Returns the function
 * that stops listening.
 */
export function listenForeground(
  source: ForegroundSource,
  onForeground: () => void,
  onBackground?: () => void,
): () => void {
  let wentToBackground = source.currentState === 'background';
  const subscription = source.addEventListener('change', (state) => {
    if (state === 'background' && !wentToBackground) onBackground?.();
    if (state === 'background') wentToBackground = true;
    if (state !== 'active' || !wentToBackground) return;
    wentToBackground = false;
    onForeground();
  });
  return () => {
    subscription.remove();
  };
}

/** The app's conversation list. */
export const useConversationStore = createConversationStore({ api });
