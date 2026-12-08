import {
  listCreateRequestSchema,
  listDetailResponseSchema,
  listItemCheckedRequestSchema,
  ListItemTextRequestSchema,
  listItemsAddRequestSchema,
  listItemsAddResponseSchema,
  type ListDetailResponse,
  type ListItemsAddResponse,
  type ListsListResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import {
  INVALID_ITEM_TEXT,
  INVALID_LIST_NAME,
  ListError,
  LIST_ITEM_NOT_FOUND,
  LIST_NOT_FOUND,
} from '../db/lists.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import { parseId } from './params.js';

interface ListRoutesOptions {
  db: Db;
}

const INVALID_LIST_ID = 'Identifiant de liste invalide.';
const INVALID_ITEM_ID = "Identifiant d'élément invalide.";
const INVALID_CHECKED = 'La case à cocher doit être vraie ou fausse.';

/** A refusal of the lists as the HTTP error the app shows. */
function httpError(error: ListError): AppError {
  switch (error.reason) {
    case 'invalid_name':
    case 'invalid_text':
      return invalidRequest(error.message);
    case 'name_taken':
    case 'lists_full':
    case 'items_full':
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
    if (error instanceof ListError) throw httpError(error);
    throw error;
  }
}

/** The name of the body, validated with the shared schema (the store checks it again). */
function bodyName(body: unknown): string {
  const parsed = listCreateRequestSchema.safeParse(body);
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

  app.post('/lists', (request, reply) => {
    const list = write(() => db.lists.create(bodyName(request.body)));
    void reply.code(201);
    return list;
  });

  app.get('/lists/:id', (request): ListDetailResponse => {
    const id = parseId(request.params, INVALID_LIST_ID);
    const read = db.lists.get(id);
    if (read === undefined) throw notFound(LIST_NOT_FOUND);
    return listDetailResponseSchema.parse(read);
  });

  app.patch('/lists/:id', (request) => {
    const id = parseId(request.params, INVALID_LIST_ID);
    return write(() => db.lists.rename(id, bodyName(request.body)));
  });

  app.delete('/lists/:id', (request, reply) => {
    const id = parseId(request.params, INVALID_LIST_ID);
    if (!db.lists.remove(id)) throw notFound(LIST_NOT_FOUND);
    return reply.code(204).send();
  });

  app.post('/lists/:id/items', (request, reply): ListItemsAddResponse => {
    const id = parseId(request.params, INVALID_LIST_ID);
    const parsed = listItemsAddRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_ITEM_TEXT);
    const items = write(() => db.lists.addItems(id, parsed.data.items));
    void reply.code(201);
    return listItemsAddResponseSchema.parse({ items });
  });

  app.patch('/lists/:id/items/:itemId', (request) => {
    const { id, itemId } = ids(request.params);
    const parsed = ListItemTextRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_ITEM_TEXT);
    return write(() => db.lists.setItemText(id, itemId, parsed.data.text));
  });

  app.patch('/lists/:id/items/:itemId/checked', (request) => {
    const { id, itemId } = ids(request.params);
    const parsed = listItemCheckedRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidRequest(INVALID_CHECKED);
    return write(() => db.lists.setItemChecked(id, itemId, parsed.data.checked));
  });

  app.delete('/lists/:id/items/:itemId', (request, reply) => {
    const { id, itemId } = ids(request.params);
    if (db.lists.get(id) === undefined) throw notFound(LIST_NOT_FOUND);
    if (!db.lists.removeItem(id, itemId)) throw notFound(LIST_ITEM_NOT_FOUND);
    return reply.code(204).send();
  });

  app.delete('/lists/:id/checked', (request, reply) => {
    const id = parseId(request.params, INVALID_LIST_ID);
    if (db.lists.get(id) === undefined) throw notFound(LIST_NOT_FOUND);
    write(() => db.lists.clearChecked(id));
    return reply.code(204).send();
  });

  done();
};
