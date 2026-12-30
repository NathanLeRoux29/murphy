import {
  pantryAddResponseSchema,
  pantryFinishResponseSchema,
  pantryItemSchema,
  pantryListResponseSchema,
  type PantryAddRequest,
  type PantryAddResponse,
  type PantryFinishResponse,
  type PantryItem,
  type PantryUpdateRequest,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the stock's routes (`/pantry`, #617): the tab Placard of the Cuisine page uses it
 * (#619). Same rules as the API client (access code, no redirect, timeout); the server's own
 * French messages (a staple refused, a full stock) are shown as they are.
 */
export interface PantryClient {
  /** Every product, by place, then the dates first, then by name. */
  list(): Promise<PantryItem[]>;
  /** Adds a product; one already there with a unit that goes with it is added to (`merged`). */
  add(item: PantryAddRequest): Promise<PantryAddResponse>;
  /**
   * Changes a product and gives it back. A quantity of 0 is not sent here: the product is then
   * finished (`finish`).
   */
  update(id: string, change: PantryUpdateRequest): Promise<PantryItem>;
  /** Takes a product out of the stock (« Retirer du placard »). */
  remove(id: string): Promise<void>;
  /** The product is finished; with `restock`, it goes back to the list « Courses » too. */
  finish(id: string, restock: boolean): Promise<PantryFinishResponse>;
}

function itemPath(id: string): string {
  return `/pantry/${encodeURIComponent(id)}`;
}

export function createPantryClient(deps: ApiClientDeps): PantryClient {
  const request = createRequester(deps);

  return {
    async list() {
      const data = await request({
        method: 'GET',
        path: '/pantry',
        status: 200,
        conversationRoute: false,
      });
      return validate(pantryListResponseSchema, data).items;
    },
    async add(item) {
      const data = await request({
        method: 'POST',
        path: '/pantry',
        body: item,
        status: 201,
        conversationRoute: false,
      });
      return validate(pantryAddResponseSchema, data);
    },
    async update(id, change) {
      const data = await request({
        method: 'PATCH',
        path: itemPath(id),
        body: change,
        status: 200,
        conversationRoute: false,
      });
      return validate(pantryItemSchema, data);
    },
    async remove(id) {
      await request({
        method: 'DELETE',
        path: itemPath(id),
        status: 204,
        conversationRoute: false,
      });
    },
    async finish(id, restock) {
      const data = await request({
        method: 'POST',
        path: `${itemPath(id)}/finish`,
        body: { restock },
        status: 200,
        conversationRoute: false,
      });
      return validate(pantryFinishResponseSchema, data);
    },
  };
}
