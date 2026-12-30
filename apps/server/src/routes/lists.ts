import {
  listNameRequestSchema,
  listItemCheckedRequestSchema,
  listItemUpdateRequestSchema,
  listItemsAddRequestSchema,
  MAX_LIST_ITEMS_PER_LIST,
  type List,
  type ListDetailResponse,
  type ListItem,
  type ListItemCheckedResponse,
  type ListItemsAddResponse,
  type ListsListResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import {
  INVALID_AISLE,
  INVALID_ITEM_TEXT,
  INVALID_LIST_NAME,
  ListError,
  LIST_ITEM_NOT_FOUND,
  LIST_ITEMS_OVERFLOW,
  LIST_NOT_FOUND,
} from '../db/lists.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import { setListItemChecked } from '../pantry/shoppingCheck.js';
import { parseId } from './params.js';

interface ListRoutesOptions {
  db: Db;
}

const INVALID_LIST_ID = 'Identifiant de liste invalide.';
const INVALID_ITEM_ID = "Identifiant d'élément invalide.";
const INVALID_CHECKED = 'La case à cocher doit être vraie ou fausse.';

/** A refusal of the lists as the HTTP error the app shows. */
export function listHttpError(error: ListError): AppError {
  switch (error.reason) {
    case 'invalid_name':
    case 'invalid_text':
    case 'invalid_aisle':
      return invalidRequest(error.message);
    case 'name_taken':
    case 'lists_full':
    case 'items_full':
    case 'fixed_list':
      return conflict(error.message);
    case 'list_not_found':
    case 'item_not_found':
      return notFound(error.message);
  }
}

/** Runs a write of the lists, its refusal turned into the HTTP error. */
function write<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ListError) throw listHttpError(error);
    throw error;
  }
}

/**
 * More items in one body than a list can hold: refused with the overflow message of the store,
 * before the schema, whose own refusal would speak of the length of a text.
 */
function tooManyItems(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || !('items' in body)) return false;
  return Array.isArray(body.items) && body.items.length > MAX_LIST_ITEMS_PER_LIST;
}

/** The name of the body, validated with the shared schema (the store checks it again). */
function bodyName(body: unknown): string {
  const parsed = listNameRequestSchema.safeParse(body);
  if (!parsed.success) throw invalidRequest(INVALID_LIST_NAME);
  return parsed.data.name;
}

/** The identifiers of a route on an item: the list, then the item. */
function ids(params: unknown): { id: string; itemId: string } {
  const { id, itemId } = params as { id?: unknown; itemId?: unknown };
  return {
    id: parseId({ id }, INVALID_LIST_ID),
    itemId: parseId({ id: itemId }, INVALID_ITEM_ID),
  };
}

export const listRoutes: FastifyPluginCallback<ListRoutesOptions> = (app, { db }, done) => {
  app.get('/lists', (): ListsListResponse => ({ lists: db.lists.list() }));

  app.post('/lists', (request, reply): List => {
    const list = write(() => db.lists.create(bodyName(request.body)));
    void reply.code(201);
    return list;
  });

  app.get('/lists/:id', (request): ListDetailResponse => {
    const id = parseId(request.params, INVALID_LIST_ID);
    const read = db.lists.get(id);
    if (read === undefined) throw notFound(LIST_NOT_FOUND);
    return read;
  });

  app.patch('/lists/:id', (request): List => {
    const id = parseId(request.params, INVALID_LIST_ID);
    return write(() => db.lists.rename(id, bodyName(request.body)));
  });

  app.delete('/lists/:id', (request, reply) => {
    const id = parseId(request.params, INVALID_LIST_ID);
    if (!write(() => db.lists.remove(id))) throw notFound(LIST_NOT_FOUND);
    return reply.code(204).send();
  });

  app.post('/lists/:id/items', (request, reply): ListItemsAddResponse => {
    const id = parseId(request.params, INVALID_LIST_ID);
    if (tooManyItems(request.body)) throw conflict(LIST_ITEMS_OVERFLOW);
    const parsed = listItemsAddRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_ITEM_TEXT);
    const items = write(() => db.lists.addItems(id, parsed.data.items));
    void reply.code(201);
    return { items };
  });

  app.patch('/lists/:id/items/:itemId', (request): ListItem => {
    const { id, itemId } = ids(request.params);
    const parsed = listItemUpdateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const aisle = parsed.error.issues.some(({ path }) => path[0] === 'aisle');
      throw invalidRequest(aisle ? INVALID_AISLE : INVALID_ITEM_TEXT);
    }
    const { text, aisle } = parsed.data;
    // The text and the aisle together, or neither; the schema wants one at least.
    return write(() =>
      db.transaction(() => {
        if (text !== undefined) {
          const item = db.lists.setItemText(id, itemId, text);
          if (aisle === undefined) return item;
        }
        return db.lists.setItemAisle(id, itemId, aisle ?? null);
      }),
    );
  });

  // The item, and what its check did to the stock for « Courses » (#617).
  app.patch('/lists/:id/items/:itemId/checked', (request): ListItemCheckedResponse => {
    const { id, itemId } = ids(request.params);
    const parsed = listItemCheckedRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_CHECKED);
    const { item, pantry } = write(() => setListItemChecked(db, id, itemId, parsed.data.checked));
    return { ...item, pantry };
  });

  app.delete('/lists/:id/items/:itemId', (request, reply) => {
    const { id, itemId } = ids(request.params);
    if (!write(() => db.lists.removeItem(id, itemId))) throw notFound(LIST_ITEM_NOT_FOUND);
    return reply.code(204).send();
  });

  app.delete('/lists/:id/checked', (request, reply) => {
    const id = parseId(request.params, INVALID_LIST_ID);
    write(() => db.lists.clearChecked(id));
    return reply.code(204).send();
  });

  done();
};
