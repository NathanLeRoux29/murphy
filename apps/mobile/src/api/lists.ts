import {
  listDetailResponseSchema,
  listItemSchema,
  listItemsAddResponseSchema,
  listSchema,
  listsListResponseSchema,
  type List,
  type ListDetailResponse,
  type ListItem,
  type ListItemUpdateRequest,
  type ListSummary,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';
import { failureMessage, failureOf, type ApiFailure } from './errors';

/**
 * The client of the lists' routes (`/lists`): the Lists screen, a list's screen and the tools
 * menu use it. Same rules as the API client (access code, no redirect, timeout); the server's
 * own French messages (a taken name, a ceiling reached, a list gone) are shown as they are.
 */
export interface ListsClient {
  /** The lists, the most recently touched first, with their counts. */
  listLists(): Promise<ListSummary[]>;
  /** One list: its to-do items in order, then its checked ones. */
  getList(id: string): Promise<ListDetailResponse>;
  /** Creates a list from its name; refused (409) when the name is taken or the ceiling is reached. */
  createList(name: string): Promise<List>;
  /** Renames a list; refused (409) when another list already carries the name. */
  renameList(id: string, name: string): Promise<List>;
  /** Deletes a list and its items. */
  deleteList(id: string): Promise<void>;
  /** Adds items at the end of the to-do ones; the server answers them in the body's order. */
  addItems(id: string, items: string[]): Promise<ListItem[]>;
  /** Changes the text of an item. */
  setItemText(listId: string, itemId: string, text: string): Promise<ListItem>;
  /** Changes the text of an item, its aisle (`null` takes it away), or both (#601). */
  updateItem(listId: string, itemId: string, changes: ListItemUpdateRequest): Promise<ListItem>;
  /** Checks or unchecks an item. */
  setItemChecked(listId: string, itemId: string, checked: boolean): Promise<ListItem>;
  /** Removes one item. */
  deleteItem(listId: string, itemId: string): Promise<void>;
  /** Removes every checked item; the to-do ones stay. */
  clearChecked(listId: string): Promise<void>;
}

/** `/lists/:id`, with the id encoded: it is appended to the server address as is. */
function listPath(id: string): string {
  return `/lists/${encodeURIComponent(id)}`;
}

/** `/lists/:id/items/:itemId`, with both ids encoded. */
function itemPath(listId: string, itemId: string): string {
  return `${listPath(listId)}/items/${encodeURIComponent(itemId)}`;
}

export function createListsClient(deps: ApiClientDeps): ListsClient {
  const request = createRequester(deps);

  async function updateItem(
    listId: string,
    itemId: string,
    changes: ListItemUpdateRequest,
  ): Promise<ListItem> {
    const data = await request({
      method: 'PATCH',
      path: itemPath(listId, itemId),
      body: changes,
      status: 200,
      conversationRoute: false,
    });
    return validate(listItemSchema, data);
  }

  return {
    async listLists() {
      const data = await request({
        method: 'GET',
        path: '/lists',
        status: 200,
        conversationRoute: false,
      });
      return validate(listsListResponseSchema, data).lists;
    },
    async getList(id) {
      const data = await request({
        method: 'GET',
        path: listPath(id),
        status: 200,
        conversationRoute: false,
      });
      return validate(listDetailResponseSchema, data);
    },
    async createList(name) {
      const data = await request({
        method: 'POST',
        path: '/lists',
        body: { name },
        status: 201,
        conversationRoute: false,
      });
      return validate(listSchema, data);
    },
    async renameList(id, name) {
      const data = await request({
        method: 'PATCH',
        path: listPath(id),
        body: { name },
        status: 200,
        conversationRoute: false,
      });
      return validate(listSchema, data);
    },
    async deleteList(id) {
      await request({
        method: 'DELETE',
        path: listPath(id),
        status: 204,
        conversationRoute: false,
      });
    },
    async addItems(id, items) {
      const data = await request({
        method: 'POST',
        path: `${listPath(id)}/items`,
        body: { items },
        status: 201,
        conversationRoute: false,
      });
      return validate(listItemsAddResponseSchema, data).items;
    },
    setItemText(listId, itemId, text) {
      return updateItem(listId, itemId, { text });
    },
    updateItem,
    async setItemChecked(listId, itemId, checked) {
      const data = await request({
        method: 'PATCH',
        path: `${itemPath(listId, itemId)}/checked`,
        body: { checked },
        status: 200,
        conversationRoute: false,
      });
      return validate(listItemSchema, data);
    },
    async deleteItem(listId, itemId) {
      await request({
        method: 'DELETE',
        path: itemPath(listId, itemId),
        status: 204,
        conversationRoute: false,
      });
    },
    async clearChecked(listId) {
      await request({
        method: 'DELETE',
        path: `${listPath(listId)}/checked`,
        status: 204,
        conversationRoute: false,
      });
    },
  };
}

/** How a change sent to the server ended: a panel shows the failure's message. */
export type ListOutcome<T = unknown> =
  { ok: true; value: T } | { ok: false; message: string; failure: ApiFailure };

/**
 * Sends a change of the lists (the Lists screen, a list's screen): its failure becomes the
 * panel's message, the server's own (clear, a 409 included), or `offline` for anything but an
 * `ApiError`, which carries no request detail. The answer of a success comes back in `value`.
 */
export async function attemptListChange<T>(change: () => Promise<T>): Promise<ListOutcome<T>> {
  try {
    return { ok: true, value: await change() };
  } catch (error) {
    const failure = failureOf(error);
    return { ok: false, message: failureMessage(failure), failure };
  }
}
