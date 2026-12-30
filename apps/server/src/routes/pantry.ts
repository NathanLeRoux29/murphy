import {
  guessAisle,
  MAX_RECIPE_INGREDIENTS,
  guessPlace,
  pantryAddRequestSchema,
  pantryFinishRequestSchema,
  pantryUpdateRequestSchema,
  pantryUseRequestSchema,
  type PantryAddResponse,
  type PantryFinishResponse,
  type PantryItem,
  type PantryListResponse,
  type PantryUseResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { ListError } from '../db/lists.js';
import {
  INVALID_PANTRY_ITEM,
  PANTRY_ITEM_NOT_FOUND,
  PantryError,
  type PantryRefusal,
} from '../db/pantry.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import { addShoppingItems } from '../meals/shopping.js';
import { listHttpError } from './lists.js';
import { parseId } from './params.js';

interface PantryRoutesOptions {
  db: Db;
}

const INVALID_PANTRY_ID = 'Identifiant de produit invalide.';
const INVALID_FINISH = '« restock » doit être vrai ou faux.';
const INVALID_USE = `Il faut de 1 à ${String(MAX_RECIPE_INGREDIENTS)} produits, chacun avec son identifiant, une quantité positive ou null, et une unité ou null.`;

/** A refusal of the stock as the HTTP error the app shows. */
function httpError(reason: PantryRefusal, message: string): AppError {
  switch (reason) {
    case 'invalid':
    case 'always_in_stock':
      return invalidRequest(message);
    case 'full':
      return conflict(message);
    case 'not_found':
      return notFound(message);
  }
}

/** Runs a write of the stock or of the lists, its refusal turned into the HTTP error. */
function write<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof PantryError) throw httpError(error.reason, error.message);
    if (error instanceof ListError) throw listHttpError(error);
    throw error;
  }
}

/**
 * The stock of the fridge, the freezer and the cupboard (#617): read it, add a product (its place
 * guessed without one), change one, remove one, finish one (back to « Courses » with `restock`),
 * and take what a recipe used.
 */
export const pantryRoutes: FastifyPluginCallback<PantryRoutesOptions> = (app, { db }, done) => {
  app.get('/pantry', (): PantryListResponse => ({ items: db.pantry.list() }));

  app.post('/pantry', (request, reply): PantryAddResponse => {
    const body = pantryAddRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_PANTRY_ITEM);
    const { name, quantity, unit, place, expiresOn } = body.data;
    const added = write(() =>
      db.pantry.add({
        name,
        quantity: quantity ?? null,
        unit: unit ?? null,
        place: place ?? guessPlace(name),
        expiresOn: expiresOn ?? null,
      }),
    );
    void reply.code(201);
    return added;
  });

  app.post('/pantry/use', (request): PantryUseResponse => {
    const body = pantryUseRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_USE);
    return db.pantry.use(body.data.items);
  });

  app.patch('/pantry/:id', (request, reply) => {
    const id = parseId(request.params, INVALID_PANTRY_ID);
    const body = pantryUpdateRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_PANTRY_ITEM);
    const changed: PantryItem | null = write(() => db.pantry.update(id, body.data));
    // A quantity of 0: the product is finished.
    if (changed === null) return reply.code(204).send();
    return changed;
  });

  app.delete('/pantry/:id', (request, reply) => {
    const id = parseId(request.params, INVALID_PANTRY_ID);
    if (!db.pantry.remove(id)) throw notFound(PANTRY_ITEM_NOT_FOUND);
    return reply.code(204).send();
  });

  app.post('/pantry/:id/finish', (request): PantryFinishResponse => {
    const id = parseId(request.params, INVALID_PANTRY_ID);
    const body = pantryFinishRequestSchema.safeParse(request.body ?? {});
    if (!body.success) throw invalidRequest(INVALID_FINISH);
    // The product goes, and with `restock` comes back to « Courses », both or neither.
    return write(() =>
      db.transaction((): PantryFinishResponse => {
        const item = db.pantry.get(id);
        if (item === undefined) throw notFound(PANTRY_ITEM_NOT_FOUND);
        db.pantry.remove(id);
        if (body.data.restock !== true) return { shopping: null };
        const { listId, added } = addShoppingItems(db, [
          { name: item.name, quantity: null, unit: null, aisle: guessAisle(item.name) },
        ]);
        return { shopping: { listId, action: added > 0 ? 'added' : 'merged' } };
      }),
    );
  });

  done();
};
