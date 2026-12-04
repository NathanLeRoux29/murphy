import type { ConversationSource } from '@murphy/shared';
import { router } from 'expo-router';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { api } from '../api';
import type { ApiClient } from '../api/client';
import { failureOf, type ApiFailure } from '../api/errors';
import { useConversationStore } from './conversations';
import { useMessageStore } from './messages';

/** Where a cited conversation opens: at the message cited, with the conversation to go back to. */
interface CitedTarget {
  id: string;
  message: string;
  /** The conversation it was opened from, `null` when there is none to go back to. */
  from: string | null;
}

interface CitedConversationsState {
  /**
   * The cited conversations the server no longer has (404 when opened): their rows are grey and
   * no longer touchable. Kept until the app closes.
   */
  deleted: ReadonlySet<string>;
  /**
   * Opens a cited conversation at its message: checks first that the server still has it, so that
   * a deleted one never opens on an empty screen but is marked `deleted`. A refused access code
   * opens nothing (Réglages open); any other failure still opens it, and its screen tells why it
   * cannot be read. Nothing opens if the screen changed conversation meanwhile, and a second touch
   * during the check does nothing.
   */
  open(source: ConversationSource): Promise<void>;
}

export type CitedConversationStore = UseBoundStore<StoreApi<CitedConversationsState>>;

export interface CitedConversationDeps {
  api: Pick<ApiClient, 'listMessages'>;
  /** The conversation on screen, `null` when none is. */
  currentConversation: () => string | null;
  navigate: (target: CitedTarget) => void;
  /** Called with each failure of the check, for the rest of the app (offline banner, Réglages). */
  onFailure: (failure: ApiFailure) => void;
  /** Called when the check succeeded: the server is reachable. */
  onSuccess: () => void;
}

export function createCitedConversationStore(deps: CitedConversationDeps): CitedConversationStore {
  /** The conversations being checked: a second touch meanwhile does nothing. */
  const checking = new Set<string>();

  return create<CitedConversationsState>()((set, get) => ({
    deleted: new Set(),

    async open({ conversationId, messageId }) {
      if (get().deleted.has(conversationId) || checking.has(conversationId)) return;
      checking.add(conversationId);
      const from = deps.currentConversation();
      let failure: ApiFailure | null = null;
      try {
        await deps.api.listMessages(conversationId);
        deps.onSuccess();
      } catch (error) {
        failure = failureOf(error);
        deps.onFailure(failure);
      } finally {
        checking.delete(conversationId);
      }
      if (failure?.kind === 'not_found') {
        set({ deleted: new Set([...get().deleted, conversationId]) });
        return;
      }
      if (failure?.kind === 'unauthorized' || deps.currentConversation() !== from) return;
      deps.navigate({
        id: conversationId,
        message: messageId,
        from: from === conversationId ? null : from,
      });
    },
  }));
}

/** The app's cited conversations: checked with the app's API client, opened by the router. */
export const useCitedConversationStore = createCitedConversationStore({
  api,
  currentConversation: () => useMessageStore.getState().conversationId,
  navigate({ id, message, from }) {
    router.navigate({
      pathname: '/c/[id]',
      params: { id, message, ...(from !== null && { from }) },
    });
  },
  onFailure(failure) {
    // About another conversation than the one on screen: a 404 leads nowhere.
    useConversationStore.getState().reportFailure(failure, null);
  },
  onSuccess() {
    useConversationStore.getState().reportSuccess();
  },
});
