import type { MailBatchConversationResponse } from '@murphy/shared';
import { router } from 'expo-router';
import { Alert } from 'react-native';

import { mailAlertsApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { useConversationStore } from './conversations';
import { useMessageStore } from './messages';

/** Where the opening of a batch ended: the conversation opened, or why nothing was. */
export type MailAlertsResult =
  { ok: true; conversationId: string } | { ok: false; message: string };

export interface MailAlertsOpenerDeps {
  /** The conversation of the batch, created or found again (`/mail/alerts/batches/:id/conversation`). */
  batchConversation(batchId: string): Promise<MailBatchConversationResponse>;
  /** Opens the conversation and launches Murphy's turn there (`MessagesState.startTurn`). */
  startTurn(conversationId: string): Promise<boolean>;
  /** Reads the list of the conversations again: the batch's may be new. */
  refreshConversations(): Promise<unknown>;
  /** Shows the conversation, over the screen on show. */
  navigate(conversationId: string): void;
  /** Tells the owner why the mails could not open. */
  alert(message: string): void;
}

/**
 * The opening of the important mails of a batch (#443), from its notification: finds the
 * conversation of the batch, launches Murphy's turn there unless it is already written (Murphy
 * speaks first, as for the briefing), then opens it. One batch at a time: a touch on a batch
 * while it is opening gets the same answer, and launches nothing more; a touch on another batch
 * is not lost, it opens after. A failure is told to the owner (the server's
 * « Ces mails importants ne sont plus connus. », say), nothing opens.
 */
export function createMailAlertsOpener(
  deps: MailAlertsOpenerDeps,
): (batchId: string) => Promise<MailAlertsResult> {
  const opening = new Map<string, Promise<MailAlertsResult>>();
  let last: Promise<unknown> = Promise.resolve();

  async function open(batchId: string): Promise<MailAlertsResult> {
    let found: MailBatchConversationResponse;
    try {
      found = await deps.batchConversation(batchId);
    } catch (error) {
      const message = failureMessage(failureOf(error));
      deps.alert(message);
      return { ok: false, message };
    }
    const { conversationId } = found;
    // Lancé avant l'ouverture de l'écran, comme le briefing : l'écran trouve la réponse en cours.
    if (!found.written) await deps.startTurn(conversationId);
    void deps.refreshConversations();
    deps.navigate(conversationId);
    return { ok: true, conversationId };
  }

  return (batchId) => {
    const known = opening.get(batchId);
    if (known !== undefined) return known;
    const next = last
      .then(() => open(batchId))
      .finally(() => {
        opening.delete(batchId);
      });
    opening.set(batchId, next);
    last = next.catch(() => undefined);
    return next;
  };
}

/** The opener of the app, on its stores and its router: what the touch on the notification calls. */
export const openMailAlerts = createMailAlertsOpener({
  batchConversation: (batchId) => mailAlertsApi.batchConversation(batchId),
  startTurn: (conversationId) =>
    useMessageStore.getState().startTurn(conversationId, { reason: 'mail' }),
  refreshConversations: () => useConversationStore.getState().refreshList(),
  navigate: (conversationId) => {
    router.navigate({ pathname: '/c/[id]', params: { id: conversationId } });
  },
  alert: (message) => {
    Alert.alert('Mails importants', message);
  },
});
