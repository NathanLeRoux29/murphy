import type { TrainingTurnConversationResponse, TrainingTurnRequest } from '@murphy/shared';
import { router } from 'expo-router';

import { trainingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { useConversationStore } from './conversations';
import { useMessageStore } from './messages';

/** Where the opening of a turn ended: the conversation opened, or why nothing was. */
export type TrainingTurnResult =
  { ok: true; conversationId: string } | { ok: false; message: string };

export interface TrainingTurnOpenerDeps {
  /** The conversation of the week of the turn, created or found again (`/training/conversation`). */
  turnConversation(request: TrainingTurnRequest): Promise<TrainingTurnConversationResponse>;
  /** Opens the conversation and launches the turn there (`MessagesState.startTurn`). */
  startTurn(conversationId: string, request: TrainingTurnRequest): Promise<boolean>;
  /** Reads the list of the conversations again: the week's may be new. */
  refreshConversations(): Promise<unknown>;
  /** Shows the conversation. */
  navigate(conversationId: string): void;
}

/**
 * The entry point of the turns the app launches (#333), for the review of the week (#336) and the
 * turn after a session (#334): finds the conversation « Entraînement · semaine N », launches the
 * turn there, then opens it, the reply under way. One at a time: a press while one is opening
 * gets the same answer, and launches nothing more.
 */
export function createTrainingTurnOpener(
  deps: TrainingTurnOpenerDeps,
): (request: TrainingTurnRequest) => Promise<TrainingTurnResult> {
  let opening: Promise<TrainingTurnResult> | null = null;

  async function open(request: TrainingTurnRequest): Promise<TrainingTurnResult> {
    let conversationId: string;
    try {
      ({ conversationId } = await deps.turnConversation(request));
    } catch (error) {
      return { ok: false, message: failureMessage(failureOf(error)) };
    }
    // Launched before the screen opens: the screen finds the reply under way, and keeps it.
    await deps.startTurn(conversationId, request);
    void deps.refreshConversations();
    deps.navigate(conversationId);
    return { ok: true, conversationId };
  }

  return (request) => {
    opening ??= open(request).finally(() => {
      opening = null;
    });
    return opening;
  };
}

/**
 * The opener of the app, on its stores and its router: what the turn after a session (#334) and
 * the review of the week (#336) call.
 *
 * @public
 */
export const openTrainingTurn = createTrainingTurnOpener({
  turnConversation: (request) => trainingApi.turnConversation(request),
  startTurn: (conversationId, request) =>
    useMessageStore.getState().startTurn(conversationId, request),
  refreshConversations: () => useConversationStore.getState().refreshList(),
  navigate: (conversationId) => {
    router.navigate({ pathname: '/c/[id]', params: { id: conversationId } });
  },
});
