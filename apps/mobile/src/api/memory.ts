import {
  memoryFactSchema,
  memoryListResponseSchema,
  undoMemoryEventResponseSchema,
  type MemoryEvent,
  type MemoryFact,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';
import { failureMessage, failureOf } from './errors';

/** How a change sent to the server ended: a panel shows the failure's message. */
export type MemoryOutcome = { ok: true } | { ok: false; message: string };

interface AttemptOptions {
  /** Said instead of the server's message (« Fait introuvable. ») when the answer is a 404. */
  notFoundMessage?: string;
  /** Called on a 404: the fact, or the event, is gone from the card. */
  onNotFound?: () => void;
}

/**
 * Sends a change of the memory card (the Mémoire screen, the panel of the line « Murphy a
 * retenu »): its failure becomes the panel's message, the server's own (clear, a 409 included),
 * or `offline` for anything but an `ApiError`, which carries no request detail.
 */
export async function attemptMemoryChange(
  change: () => Promise<void>,
  { notFoundMessage, onNotFound }: AttemptOptions = {},
): Promise<MemoryOutcome> {
  try {
    await change();
    return { ok: true };
  } catch (error) {
    const failure = failureOf(error);
    if (failure.kind === 'server' && failure.status === 404) {
      onNotFound?.();
      if (notFoundMessage !== undefined) return { ok: false, message: notFoundMessage };
    }
    return { ok: false, message: failureMessage(failure) };
  }
}

/**
 * The client of the memory card's routes (`/memory`), apart from the API client: the Mémoire
 * screen uses it, and the line « Murphy a retenu » under a reply too. Same rules as the API client
 * (access code, no redirect, timeout); a 404 keeps the server's message (« Fait introuvable. »),
 * since it is not about a conversation.
 */
export interface MemoryClient {
  /** The card, the most recently learned fact first; a fact it cannot read is left out. */
  listFacts(): Promise<MemoryFact[]>;
  /** Adds a fact by hand (« Ajouté par toi »); refused (409) when the card is full. */
  addFact(text: string): Promise<MemoryFact>;
  /** Corrects a fact: « Dit par toi », or still « Ajouté par toi » for a fact added by hand. */
  correctFact(id: string, text: string): Promise<MemoryFact>;
  deleteFact(id: string): Promise<void>;
  /** Empties the card, and drops every memory event, conversations untouched. */
  clearMemory(): Promise<void>;
  /**
   * Undoes what Murphy did to the card during a reply: gives the events now undone. For the line
   * « Murphy a retenu » under a reply.
   */
  undoEvent(id: string): Promise<MemoryEvent[]>;
}

/** `/memory/:id`, with the id encoded: it is appended to the server address as is. */
function factPath(id: string): string {
  return `/memory/${encodeURIComponent(id)}`;
}

export function createMemoryClient(deps: ApiClientDeps): MemoryClient {
  const request = createRequester(deps);

  return {
    async listFacts() {
      const data = await request({
        method: 'GET',
        path: '/memory',
        status: 200,
        conversationRoute: false,
      });
      return validate(memoryListResponseSchema, data).facts;
    },
    async addFact(text) {
      const data = await request({
        method: 'POST',
        path: '/memory',
        body: { text },
        status: 201,
        conversationRoute: false,
      });
      return validate(memoryFactSchema, data);
    },
    async correctFact(id, text) {
      const data = await request({
        method: 'PATCH',
        path: factPath(id),
        body: { text },
        status: 200,
        conversationRoute: false,
      });
      return validate(memoryFactSchema, data);
    },
    async deleteFact(id) {
      await request({
        method: 'DELETE',
        path: factPath(id),
        status: 204,
        conversationRoute: false,
      });
    },
    async clearMemory() {
      await request({
        method: 'DELETE',
        path: '/memory',
        status: 204,
        conversationRoute: false,
      });
    },
    // Not used by the Mémoire screen: the line under a reply undoes from its panel.
    async undoEvent(id) {
      const data = await request({
        method: 'POST',
        path: `/memory/events/${encodeURIComponent(id)}/undo`,
        status: 200,
        conversationRoute: false,
      });
      return validate(undoMemoryEventResponseSchema, data).events;
    },
  };
}
