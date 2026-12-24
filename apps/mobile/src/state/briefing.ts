import type { BriefingConversationResponse, BriefingTurnRequest } from '@murphy/shared';
import { router } from 'expo-router';
import { Alert } from 'react-native';

import { briefingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { localDateOf } from '../format/greetings';
import { useConversationStore } from './conversations';
import { useMessageStore } from './messages';

/** Where the opening of the briefing ended: the conversation opened, or why nothing was. */
export type BriefingResult = { ok: true; conversationId: string } | { ok: false; message: string };

export interface BriefingOpenerDeps {
  /** The local day of the phone, `YYYY-MM-DD`: read at each opening. */
  today(): string;
  /** The conversation of the day, created or found again (`/briefing/conversation`). */
  dayConversation(request: BriefingTurnRequest): Promise<BriefingConversationResponse>;
  /** Opens the conversation and launches the briefing there (`MessagesState.startTurn`). */
  startTurn(conversationId: string): Promise<boolean>;
  /** Reads the list of the conversations again: the day's may be new. */
  refreshConversations(): Promise<unknown>;
  /** Shows the conversation, over the screen on show. */
  navigate(conversationId: string): void;
  /** Tells the owner why the briefing could not open. */
  alert(message: string): void;
}

/**
 * The opening of the briefing of the day (#386), from its notification or the tools menu: finds
 * the conversation « Briefing du … » of the phone's day, opens it, then launches the briefing
 * there unless it is already written. One at a time: a press while one is opening gets the same
 * answer, and launches nothing more. A failure is told to the owner, nothing opens.
 */
export function createBriefingOpener(deps: BriefingOpenerDeps): () => Promise<BriefingResult> {
  let opening: Promise<BriefingResult> | null = null;

  async function open(): Promise<BriefingResult> {
    let found: BriefingConversationResponse;
    try {
      found = await deps.dayConversation({ date: deps.today() });
    } catch (error) {
      const message = failureMessage(failureOf(error));
      deps.alert(message);
      return { ok: false, message };
    }
    const { conversationId } = found;
    // L'écran s'ouvre dès que la discussion est connue (#520, point 24), puis le tour part : il
    // partage la lecture de l'écran (`open`, #538), et l'écran montre la réponse en cours. Un
    // briefing déjà rédigé se rouvre tel quel, sans relancer Murphy.
    void deps.refreshConversations();
    deps.navigate(conversationId);
    if (!found.written) await deps.startTurn(conversationId);
    return { ok: true, conversationId };
  }

  return () => {
    opening ??= open().finally(() => {
      opening = null;
    });
    return opening;
  };
}

/**
 * The opener of the app, on its stores and its router: what the notification of the briefing and
 * the entry « Briefing du jour » of the tools menu call.
 */
export const openBriefing = createBriefingOpener({
  today: () => localDateOf(new Date()),
  dayConversation: (request) => briefingApi.dayConversation(request),
  startTurn: (conversationId) =>
    useMessageStore.getState().startTurn(conversationId, { reason: 'briefing' }),
  refreshConversations: () => useConversationStore.getState().refreshList(),
  navigate: (conversationId) => {
    router.navigate({ pathname: '/c/[id]', params: { id: conversationId } });
  },
  alert: (message) => {
    Alert.alert('Briefing du matin', message);
  },
});
