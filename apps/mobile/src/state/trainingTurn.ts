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
  /** The conversation of the turn, created or found again (`/training/conversation`). */
  turnConversation(request: TrainingTurnRequest): Promise<TrainingTurnConversationResponse>;
  /** Opens the conversation and launches the turn there (`MessagesState.startTurn`). */
  startTurn(conversationId: string, request: TrainingTurnRequest): Promise<boolean>;
  /** Reads the list of the conversations again: the turn's may be new. */
  refreshConversations(): Promise<unknown>;
  /** Shows the conversation: over the screen on top, or in its place (`replace`). */
  navigate(conversationId: string, how: 'navigate' | 'replace'): void;
}

export interface TrainingTurnOpenOptions {
  /**
   * The conversation takes the place of the screen that launched the turn — « C’était
   * comment ? » (#357): going back from it never comes back to a form already sent.
   */
  replace?: boolean;
}

/**
 * The entry point of the turns the app launches (#333), for the review of the week (#336) and the
 * turn after a session (#334): finds the conversation « Entraînement · semaine N », or the
 * session's own after it (#449), launches the turn there, then opens it, the reply under way. One
 * at a time: a press while one is opening gets the same answer, and launches nothing more.
 */
export function createTrainingTurnOpener(
  deps: TrainingTurnOpenerDeps,
): (
  request: TrainingTurnRequest,
  options?: TrainingTurnOpenOptions,
) => Promise<TrainingTurnResult> {
  let opening: Promise<TrainingTurnResult> | null = null;

  async function open(
    request: TrainingTurnRequest,
    options: TrainingTurnOpenOptions,
  ): Promise<TrainingTurnResult> {
    let conversationId: string;
    try {
      ({ conversationId } = await deps.turnConversation(request));
    } catch (error) {
      return { ok: false, message: failureMessage(failureOf(error)) };
    }
    // Launched before the screen opens: the screen finds the reply under way, and keeps it.
    await deps.startTurn(conversationId, request);
    void deps.refreshConversations();
    deps.navigate(conversationId, options.replace === true ? 'replace' : 'navigate');
    return { ok: true, conversationId };
  }

  return (request, options = {}) => {
    opening ??= open(request, options).finally(() => {
      opening = null;
    });
    return opening;
  };
}

/**
 * The opener of the app, on its stores and its router: what the turn after a session (#334) and
 * the review of the week (#336) call.
 */
export const openTrainingTurn = createTrainingTurnOpener({
  turnConversation: (request) => trainingApi.turnConversation(request),
  startTurn: (conversationId, request) =>
    useMessageStore.getState().startTurn(conversationId, request),
  refreshConversations: () => useConversationStore.getState().refreshList(),
  navigate: (conversationId, how) => {
    const href = { pathname: '/c/[id]', params: { id: conversationId } } as const;
    if (how === 'replace') router.replace(href);
    else router.navigate(href);
  },
});
