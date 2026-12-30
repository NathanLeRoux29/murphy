import {
  apiErrorSchema,
  MAX_PANTRY_ITEMS,
  pantryAddResponseSchema,
  pantryFinishResponseSchema,
  pantryItemSchema,
  pantryListResponseSchema,
  pantryUseResponseSchema,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';
import { ALWAYS_IN_STOCK, INVALID_PANTRY_ITEM, PANTRY_FULL } from '../db/pantry.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const NOT_FOUND = 'Produit introuvable.';

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

describe('pantry routes', () => {
  it('rejects every route without the access code', async () => {
    const { app } = await buildTestApp();
    const routes = [
      ['GET', '/pantry'],
      ['POST', '/pantry'],
      ['PATCH', `/pantry/${UNKNOWN_ID}`],
      ['DELETE', `/pantry/${UNKNOWN_ID}`],
      ['POST', `/pantry/${UNKNOWN_ID}/finish`],
      ['POST', '/pantry/use'],
    ] as const;
    for (const [method, url] of routes) {
      const response = await app.inject({ method, url });
      expect(response.statusCode).toBe(401);
    }
  });

  describe('GET and POST /pantry', () => {
    it('adds a product (201), its place guessed without one, and lists the stock in order', async () => {
      const { app, authHeaders } = await buildTestApp();
      const add = (payload: object) =>
        app.inject({ method: 'POST', url: '/pantry', headers: authHeaders, payload });
      const eggs = await add({ name: 'œufs', quantity: 6, expiresOn: '2027-01-04' });
      expect(eggs.statusCode).toBe(201);
      expect(pantryAddResponseSchema.parse(eggs.json())).toMatchObject({
        merged: false,
        item: { name: 'œufs', quantity: 6, unit: null, place: 'fridge', expiresOn: '2027-01-04' },
      });
      await add({ name: 'riz', place: 'pantry' });
      await add({ name: 'petits pois surgelés', quantity: 1, unit: 'kg' });
      const more = await add({ name: 'Œuf', quantity: 2 });
      expect(pantryAddResponseSchema.parse(more.json())).toMatchObject({
        merged: true,
        item: { name: 'œufs', quantity: 8 },
      });
      const list = await app.inject({ method: 'GET', url: '/pantry', headers: authHeaders });
      expect(list.statusCode).toBe(200);
      expect(
        pantryListResponseSchema.parse(list.json()).items.map(({ name, place }) => [name, place]),
      ).toEqual([
        ['œufs', 'fridge'],
        ['petits pois surgelés', 'freezer'],
        ['riz', 'pantry'],
      ]);
    });

    it('refuses an invalid product, a staple (400) and a full stock (409)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const add = (payload: object) =>
        app.inject({ method: 'POST', url: '/pantry', headers: authHeaders, payload });
      for (const payload of [
        {},
        { name: '' },
        { name: 'riz', unit: 'g' },
        { name: 'riz', place: 'cave' },
      ]) {
        const refused = await add(payload);
        expect(refused.statusCode).toBe(400);
        expectError(refused.json(), 'invalid_request', INVALID_PANTRY_ITEM);
      }
      const salt = await add({ name: 'Sel' });
      expect(salt.statusCode).toBe(400);
      expectError(salt.json(), 'invalid_request', ALWAYS_IN_STOCK);
      for (let index = 0; index < MAX_PANTRY_ITEMS; index++) {
        db.pantry.add({
          name: `produit ${String(index)}`,
          quantity: null,
          unit: null,
          place: 'pantry',
          expiresOn: null,
        });
      }
      const full = await add({ name: 'un de trop' });
      expect(full.statusCode).toBe(409);
      expectError(full.json(), 'conflict', PANTRY_FULL);
    });
  });

  describe('PATCH and DELETE /pantry/:id', () => {
    it('changes a product (200), removes it at 0 (204), and removes it (204)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const { item } = db.pantry.add({
        name: 'courgettes',
        quantity: 2,
        unit: null,
        place: 'fridge',
        expiresOn: null,
      });
      const patch = (id: string, payload: object) =>
        app.inject({ method: 'PATCH', url: `/pantry/${id}`, headers: authHeaders, payload });
      const changed = await patch(item.id, {
        quantity: 3,
        place: 'freezer',
        expiresOn: '2027-01-02',
      });
      expect(changed.statusCode).toBe(200);
      expect(pantryItemSchema.parse(changed.json())).toMatchObject({
        quantity: 3,
        place: 'freezer',
        expiresOn: '2027-01-02',
      });
      const finished = await patch(item.id, { quantity: 0 });
      expect(finished.statusCode).toBe(204);
      expect(db.pantry.get(item.id)).toBeUndefined();

      const other = db.pantry.add({
        name: 'riz',
        quantity: null,
        unit: null,
        place: 'pantry',
        expiresOn: null,
      });
      const removed = await app.inject({
        method: 'DELETE',
        url: `/pantry/${other.item.id}`,
        headers: authHeaders,
      });
      expect(removed.statusCode).toBe(204);
      expect(db.pantry.list()).toEqual([]);
    });

    it('refuses an invalid change, a staple (400), a product not there or an invalid id (404, 400)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const { item } = db.pantry.add({
        name: 'riz',
        quantity: null,
        unit: null,
        place: 'pantry',
        expiresOn: null,
      });
      const patch = (id: string, payload: object) =>
        app.inject({ method: 'PATCH', url: `/pantry/${id}`, headers: authHeaders, payload });
      for (const payload of [{}, { quantity: -1 }, { unit: 'g' }, { place: 'cave' }]) {
        const refused = await patch(item.id, payload);
        expect(refused.statusCode).toBe(400);
        expectError(refused.json(), 'invalid_request', INVALID_PANTRY_ITEM);
      }
      const staple = await patch(item.id, { name: 'farine' });
      expect(staple.statusCode).toBe(400);
      expectError(staple.json(), 'invalid_request', ALWAYS_IN_STOCK);
      const missing = await patch(UNKNOWN_ID, { quantity: 1 });
      expect(missing.statusCode).toBe(404);
      expectError(missing.json(), 'not_found', NOT_FOUND);
      const gone = await app.inject({
        method: 'DELETE',
        url: `/pantry/${UNKNOWN_ID}`,
        headers: authHeaders,
      });
      expect(gone.statusCode).toBe(404);
      expectError(gone.json(), 'not_found', NOT_FOUND);
      const invalid = await patch('pas-un-id', { quantity: 1 });
      expect(invalid.statusCode).toBe(400);
    });
  });

  describe('POST /pantry/:id/finish', () => {
    it('removes the product, without « Courses » unless asked', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const { item } = db.pantry.add({
        name: 'lait',
        quantity: 1,
        unit: 'l',
        place: 'fridge',
        expiresOn: null,
      });
      const finished = await app.inject({
        method: 'POST',
        url: `/pantry/${item.id}/finish`,
        headers: authHeaders,
        payload: { restock: false },
      });
      expect(finished.statusCode).toBe(200);
      expect(pantryFinishResponseSchema.parse(finished.json())).toEqual({ shopping: null });
      expect(db.pantry.get(item.id)).toBeUndefined();
      expect(db.lists.list().map(({ name }) => name)).not.toContain('Courses');
    });

    it('with restock, adds it to « Courses » with its aisle, or joins an item still to do', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const finish = (id: string) =>
        app.inject({
          method: 'POST',
          url: `/pantry/${id}/finish`,
          headers: authHeaders,
          payload: { restock: true },
        });
      const milk = db.pantry.add({
        name: 'lait',
        quantity: 1,
        unit: 'l',
        place: 'fridge',
        expiresOn: null,
      });
      const added = await finish(milk.item.id);
      expect(added.statusCode).toBe(200);
      const body = pantryFinishResponseSchema.parse(added.json());
      expect(body.shopping?.action).toBe('added');
      expect(db.lists.get(body.shopping?.listId ?? '')?.items).toMatchObject([
        { text: 'lait', aisle: 'dairy', checked: false },
      ]);
      const again = db.pantry.add({
        name: 'Lait',
        quantity: null,
        unit: null,
        place: 'fridge',
        expiresOn: null,
      });
      const merged = await finish(again.item.id);
      expect(pantryFinishResponseSchema.parse(merged.json()).shopping?.action).toBe('merged');
      expect(db.lists.get(body.shopping?.listId ?? '')?.items).toHaveLength(1);
    });

    it('refuses a product not there (404), and keeps it when « Courses » refuses (409)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const missing = await app.inject({
        method: 'POST',
        url: `/pantry/${UNKNOWN_ID}/finish`,
        headers: authHeaders,
        payload: { restock: true },
      });
      expect(missing.statusCode).toBe(404);
      expectError(missing.json(), 'not_found', NOT_FOUND);
      const list = db.lists.create('Courses');
      db.lists.addItems(
        list.id,
        Array.from({ length: 300 }, (_, index) => `chose ${String(index)}`),
      );
      const { item } = db.pantry.add({
        name: 'lait',
        quantity: 1,
        unit: 'l',
        place: 'fridge',
        expiresOn: null,
      });
      const full = await app.inject({
        method: 'POST',
        url: `/pantry/${item.id}/finish`,
        headers: authHeaders,
        payload: { restock: true },
      });
      expect(full.statusCode).toBe(409);
      expect(db.pantry.get(item.id)).toBeDefined();
    });
  });

  describe('POST /pantry/use', () => {
    it('takes what was used in one transaction', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const chicken = db.pantry.add({
        name: 'poulet',
        quantity: 1,
        unit: 'kg',
        place: 'fridge',
        expiresOn: null,
      });
      const cheese = db.pantry.add({
        name: 'parmesan',
        quantity: null,
        unit: null,
        place: 'fridge',
        expiresOn: null,
      });
      const used = await app.inject({
        method: 'POST',
        url: '/pantry/use',
        headers: authHeaders,
        payload: {
          items: [
            { id: chicken.item.id, quantity: 600, unit: 'g' },
            { id: cheese.item.id, quantity: null, unit: null },
            { id: UNKNOWN_ID, quantity: 1, unit: null },
          ],
        },
      });
      expect(used.statusCode).toBe(200);
      expect(pantryUseResponseSchema.parse(used.json())).toEqual({
        removed: 1,
        updated: 1,
        missing: 1,
      });
      expect(db.pantry.list()).toMatchObject([{ name: 'poulet', quantity: 0.4, unit: 'kg' }]);
    });

    it('refuses an invalid body (400), nothing taken', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const { item } = db.pantry.add({
        name: 'poulet',
        quantity: 1,
        unit: 'kg',
        place: 'fridge',
        expiresOn: null,
      });
      for (const payload of [
        {},
        { items: [] },
        { items: [{ id: item.id, quantity: 0, unit: null }] },
        { items: [{ id: item.id, quantity: 100 }] },
      ]) {
        const refused = await app.inject({
          method: 'POST',
          url: '/pantry/use',
          headers: authHeaders,
          payload,
        });
        expect(refused.statusCode).toBe(400);
      }
      expect(db.pantry.get(item.id)?.quantity).toBe(1);
    });
  });
});
