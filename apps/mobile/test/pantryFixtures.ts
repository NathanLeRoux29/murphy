import {
  alwaysInStock,
  guessPlace,
  pantryAddRequestSchema,
  pantryUpdateRequestSchema,
  PANTRY_PLACES,
  type PantryItem,
} from '@murphy/shared';

import { json, type Request } from './fakeServer';

/** A UUID built from a counter, so that each product of the fixtures keeps its own. */
export function pantryId(n: number): string {
  return `${String(n).padStart(8, '0')}-5555-4555-8555-555555555555`;
}

const STAMP = '2026-12-28T08:00:00.000Z';

/** A product of the stock: a name, and the rest as given (in the fridge, without amount nor date). */
export function pantryItem(n: number, name: string, more: Partial<PantryItem> = {}): PantryItem {
  return {
    id: pantryId(n),
    name,
    quantity: null,
    unit: null,
    place: 'fridge',
    expiresOn: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...more,
  };
}

/** The stock of the fake server, and the items « Fini, à racheter » sent to « Courses ». */
export interface PantryState {
  items: PantryItem[];
  restocked: string[];
  next: number;
}

export function pantryState(items: PantryItem[] = []): PantryState {
  return { items: [...items], restocked: [], next: 900 };
}

/** The products as `GET /pantry` gives them: by place, then the dates first, then by name. */
function sorted(items: PantryItem[]): PantryItem[] {
  return [...items].sort((a, b) => {
    const place = PANTRY_PLACES.indexOf(a.place) - PANTRY_PLACES.indexOf(b.place);
    if (place !== 0) return place;
    if (a.expiresOn !== b.expiresOn) {
      if (a.expiresOn === null) return 1;
      if (b.expiresOn === null) return -1;
      return a.expiresOn < b.expiresOn ? -1 : 1;
    }
    return a.name.localeCompare(b.name, 'fr');
  });
}

const NOT_FOUND = json({ error: { code: 'not_found', message: 'Ce produit n’existe plus.' } }, 404);

/**
 * The routes `/pantry` of the fake server, on `state`: the stock, a product added (its place
 * guessed without one, a staple refused), changed (a quantity of 0 finishes it), removed, finished
 * (back to « Courses » with `restock`). `override` answers first when it gives a response.
 */
export function pantryHandler(
  state: PantryState,
  override?: (request: Request) => Response | Promise<Response> | undefined,
): (request: Request) => Response | Promise<Response> {
  return (request) => {
    const forced = override?.(request);
    if (forced !== undefined) return forced;
    if (request.path === '/pantry' && request.method === 'GET') {
      return json({ items: sorted(state.items) });
    }
    if (request.path === '/pantry' && request.method === 'POST') {
      const body = pantryAddRequestSchema.parse(request.body);
      if (alwaysInStock(body.name)) {
        return json(
          {
            error: {
              code: 'invalid_request',
              message: 'Les produits de base sont supposés toujours là.',
            },
          },
          400,
        );
      }
      state.next += 1;
      const item = pantryItem(state.next, body.name, {
        quantity: body.quantity ?? null,
        unit: body.unit ?? null,
        place: body.place ?? guessPlace(body.name),
        expiresOn: body.expiresOn ?? null,
      });
      state.items.push(item);
      return json({ item, merged: false }, 201);
    }
    const match = /^\/pantry\/([\da-f-]+)(\/finish)?$/u.exec(request.path);
    const existing = state.items.find((item) => item.id === match?.[1]);
    if (match === null || existing === undefined) return NOT_FOUND;
    const remove = () => {
      state.items = state.items.filter((item) => item.id !== existing.id);
    };
    if (match[2] === '/finish' && request.method === 'POST') {
      remove();
      const { restock } = (request.body ?? {}) as { restock?: boolean };
      if (restock !== true) return json({ shopping: null });
      state.restocked.push(existing.name);
      return json({
        shopping: { listId: '9b3f2c1d-4e5a-4b6c-8d7e-0f1a2b3c4d5e', action: 'added' },
      });
    }
    if (request.method === 'DELETE') {
      remove();
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'PATCH') return json({}, 405);
    const body = pantryUpdateRequestSchema.parse(request.body);
    if (body.quantity === 0) {
      remove();
      return new Response(null, { status: 204 });
    }
    const changed: PantryItem = {
      ...existing,
      ...(body.name !== undefined && { name: body.name }),
      ...(body.quantity !== undefined && {
        quantity: body.quantity,
        unit: body.quantity === null ? null : existing.unit,
      }),
      ...(body.unit !== undefined && { unit: body.unit }),
      ...(body.place !== undefined && { place: body.place }),
      ...(body.expiresOn !== undefined && { expiresOn: body.expiresOn }),
    };
    state.items = state.items.map((item) => (item.id === existing.id ? changed : item));
    return json(changed);
  };
}
