import {
  memoryFactSchema,
  memoryListResponseSchema,
  undoMemoryEventResponseSchema,
  type MemoryEvent,
  type MemoryFact,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the memory card's routes (`/memory`), apart from the API client: the Mémoire
 * screen uses it, and the line « Murphy a retenu » under a reply will too (#163). Same rules as the API client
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
   * « Murphy a retenu » under a reply, to come with #163.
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
    // Not used by the Mémoire screen: kept, and tested, for the line under a reply (#163).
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
