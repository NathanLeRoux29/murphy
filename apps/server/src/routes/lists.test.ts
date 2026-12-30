import {
  apiErrorSchema,
  MAX_LISTS,
  MAX_LIST_ITEMS_PER_LIST,
  listDetailResponseSchema,
  listItemCheckedResponseSchema,
  listItemSchema,
  listItemsAddResponseSchema,
  listsListResponseSchema,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

const INVALID_NAME = 'Le nom doit contenir entre 1 et 40 caractères.';
const INVALID_TEXT = "L'élément doit contenir entre 1 et 120 caractères.";
const NAME_TAKEN = 'Une liste porte déjà ce nom.';
const LISTS_FULL = "Tu as 50 listes : supprime d'abord une liste.";
const ITEMS_FULL = "Cette liste est pleine (300 éléments) : supprime d'abord des éléments.";
const ITEMS_OVERFLOW =
  "Cet ajout dépasserait la limite de 300 éléments par liste : rien n'est ajouté.";
const LIST_NOT_FOUND = 'Liste introuvable.';
const ITEM_NOT_FOUND = 'Élément introuvable.';
const FIXED_LIST = 'La liste « À faire » est fixe : elle ne peut être ni renommée ni supprimée.';

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

describe('lists routes', () => {
  it('rejects every route without the access code', async () => {
    const { app } = await buildTestApp();
    const routes = [
      ['GET', '/lists'],
      ['POST', '/lists'],
      ['GET', `/lists/${UNKNOWN_ID}`],
      ['PATCH', `/lists/${UNKNOWN_ID}`],
      ['DELETE', `/lists/${UNKNOWN_ID}`],
      ['POST', `/lists/${UNKNOWN_ID}/items`],
      ['PATCH', `/lists/${UNKNOWN_ID}/items/${UNKNOWN_ID}`],
      ['PATCH', `/lists/${UNKNOWN_ID}/items/${UNKNOWN_ID}/checked`],
      ['DELETE', `/lists/${UNKNOWN_ID}/items/${UNKNOWN_ID}`],
      ['DELETE', `/lists/${UNKNOWN_ID}/checked`],
    ] as const;
    for (const [method, url] of routes) {
      const response = await app.inject({ method, url });
      expect(response.statusCode).toBe(401);
      expectError(response.json(), 'unauthorized', "Code d'accès incorrect.");
    }
  });

  describe('GET /lists', () => {
    it('returns the fixed list « À faire » alone at first, empty', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({ method: 'GET', url: '/lists', headers: authHeaders });
      expect(response.statusCode).toBe(200);
      const { lists } = listsListResponseSchema.parse(response.json());
      expect(lists).toEqual([
        expect.objectContaining({ name: 'À faire', fixed: true, todoCount: 0, itemCount: 0 }),
      ]);
    });

    it('returns « À faire » first, then the lists the most recently touched first', async () => {
      let clock = 1_000;
      const { app, db, authHeaders } = await buildTestApp({
        dbOptions: { now: () => (clock += 10) },
      });
      const first = db.lists.create('Courses');
      db.lists.create('Films');
      db.lists.addItems(first.id, ['Du lait', 'Pain']);
      db.lists.setItemChecked(first.id, db.lists.get(first.id)?.items[0]?.id ?? '', true);

      const response = await app.inject({ method: 'GET', url: '/lists', headers: authHeaders });
      const { lists } = listsListResponseSchema.parse(response.json());
      expect(lists.map((list) => [list.name, list.fixed])).toEqual([
        ['À faire', true],
        ['Courses', false],
        ['Films', false],
      ]);
      expect(lists[1]).toMatchObject({ todoCount: 1, itemCount: 2 });
      expect(lists[2]).toMatchObject({ todoCount: 0, itemCount: 0 });
    });
  });

  describe('the fixed list « À faire » (#457)', () => {
    /** The id of « À faire ». */
    function todoId(db: Awaited<ReturnType<typeof buildTestApp>>['db']): string {
      const found = db.lists.list().find((list) => list.fixed);
      if (found === undefined) throw new Error('No fixed list.');
      return found.id;
    }

    it('refuses its rename and its deletion (409), the reason in French, and stays', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const id = todoId(db);
      const rename = await app.inject({
        method: 'PATCH',
        url: `/lists/${id}`,
        headers: authHeaders,
        payload: { name: 'Tâches' },
      });
      expect(rename.statusCode).toBe(409);
      expectError(rename.json(), 'conflict', FIXED_LIST);
      const removal = await app.inject({
        method: 'DELETE',
        url: `/lists/${id}`,
        headers: authHeaders,
      });
      expect(removal.statusCode).toBe(409);
      expectError(removal.json(), 'conflict', FIXED_LIST);
      expect(db.lists.get(id)?.list).toMatchObject({ name: 'À faire', fixed: true });
    });

    it('takes, checks and gives back its items like any list', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const id = todoId(db);
      const added = await app.inject({
        method: 'POST',
        url: `/lists/${id}/items`,
        headers: authHeaders,
        payload: { items: ['Appeler le plombier'] },
      });
      expect(added.statusCode).toBe(201);
      const [item] = listItemsAddResponseSchema.parse(added.json()).items;
      const checked = await app.inject({
        method: 'PATCH',
        url: `/lists/${id}/items/${item?.id ?? ''}/checked`,
        headers: authHeaders,
        payload: { checked: true },
      });
      expect(checked.statusCode).toBe(200);
      const removed = await app.inject({
        method: 'DELETE',
        url: `/lists/${id}/items/${item?.id ?? ''}`,
        headers: authHeaders,
      });
      expect(removed.statusCode).toBe(204);
      expect(db.lists.get(id)?.items).toEqual([]);
    });
  });

  describe('POST /lists', () => {
    it('creates a list (201), its name cleaned', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'POST',
        url: '/lists',
        headers: authHeaders,
        payload: { name: '  Épicerie du  coin ' },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({ name: 'Épicerie du coin' });
    });

    it.each([
      ['absent', {}],
      ['empty', { name: '' }],
      ['made of spaces', { name: '   ' }],
      ['too long', { name: 'x'.repeat(41) }],
      ['not a string', { name: 42 }],
    ])('refuses a %s name (400)', async (_label, payload) => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'POST',
        url: '/lists',
        headers: authHeaders,
        payload,
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', INVALID_NAME);
    });

    it('refuses a name already taken, without case nor accents (409)', async () => {
      const { app, authHeaders } = await buildTestApp();
      await app.inject({
        method: 'POST',
        url: '/lists',
        headers: authHeaders,
        payload: { name: 'Courses' },
      });
      const response = await app.inject({
        method: 'POST',
        url: '/lists',
        headers: authHeaders,
        payload: { name: '  COURSES ' },
      });
      expect(response.statusCode).toBe(409);
      expectError(response.json(), 'conflict', NAME_TAKEN);
    });

    it('refuses a list beyond the ceiling (409)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      // « À faire » counts among them.
      for (let index = 0; index < MAX_LISTS - 1; index += 1) {
        db.lists.create(`Liste ${String(index)}`);
      }
      const response = await app.inject({
        method: 'POST',
        url: '/lists',
        headers: authHeaders,
        payload: { name: 'Une de plus' },
      });
      expect(response.statusCode).toBe(409);
      expectError(response.json(), 'conflict', LISTS_FULL);
    });
  });

  describe('GET /lists/:id', () => {
    it('returns the list, its to-do items in order, then the checked ones', async () => {
      let clock = 1_000;
      const { app, db, authHeaders } = await buildTestApp({
        dbOptions: { now: () => (clock += 10) },
      });
      const list = db.lists.create('Courses');
      const items = db.lists.addItems(list.id, ['Du lait', 'Pain', 'Beurre']);
      db.lists.setItemChecked(list.id, items[1]?.id ?? '', true);
      db.lists.setItemChecked(list.id, items[0]?.id ?? '', true);

      const response = await app.inject({
        method: 'GET',
        url: `/lists/${list.id}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(200);
      const { list: read, items: readItems } = listDetailResponseSchema.parse(response.json());
      expect(read.id).toBe(list.id);
      expect(read.name).toBe(list.name);
      expect(read.createdAt).toBe(list.createdAt);
      // Adding and checking items moved the list: its updatedAt is later.
      expect(Date.parse(read.updatedAt)).toBeGreaterThan(Date.parse(list.updatedAt));
      expect(readItems.map((item) => item.text)).toEqual(['Beurre', 'Du lait', 'Pain']);
      expect(readItems.map((item) => item.checked)).toEqual([false, true, true]);
    });

    it('refuses an invalid identifier (400), then an unknown list (404)', async () => {
      const { app, authHeaders } = await buildTestApp();
      const invalid = await app.inject({
        method: 'GET',
        url: '/lists/not-a-uuid',
        headers: authHeaders,
      });
      expect(invalid.statusCode).toBe(400);
      expectError(invalid.json(), 'invalid_request', 'Identifiant de liste invalide.');
      const unknown = await app.inject({
        method: 'GET',
        url: `/lists/${UNKNOWN_ID}`,
        headers: authHeaders,
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', LIST_NOT_FOUND);
    });
  });

  describe('PATCH /lists/:id', () => {
    it('renames a list (200)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const response = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}`,
        headers: authHeaders,
        payload: { name: '  Courses du  soir ' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: list.id, name: 'Courses du soir' });
    });

    it('refuses an invalid name (400), an unknown list (404), a taken name (409)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      db.lists.create('Courses');
      const other = db.lists.create('Bricolage');
      const invalid = await app.inject({
        method: 'PATCH',
        url: `/lists/${other.id}`,
        headers: authHeaders,
        payload: { name: '' },
      });
      expect(invalid.statusCode).toBe(400);
      expectError(invalid.json(), 'invalid_request', INVALID_NAME);
      const unknown = await app.inject({
        method: 'PATCH',
        url: `/lists/${UNKNOWN_ID}`,
        headers: authHeaders,
        payload: { name: 'X' },
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', LIST_NOT_FOUND);
      const taken = await app.inject({
        method: 'PATCH',
        url: `/lists/${other.id}`,
        headers: authHeaders,
        payload: { name: 'courses' },
      });
      expect(taken.statusCode).toBe(409);
      expectError(taken.json(), 'conflict', NAME_TAKEN);
    });
  });

  describe('DELETE /lists/:id', () => {
    it('removes the list and its items (204)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      db.lists.addItems(list.id, ['Du lait']);
      const response = await app.inject({
        method: 'DELETE',
        url: `/lists/${list.id}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect(db.lists.get(list.id)).toBeUndefined();
    });

    it('refuses an unknown list (404)', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'DELETE',
        url: `/lists/${UNKNOWN_ID}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', LIST_NOT_FOUND);
    });
  });

  describe('POST /lists/:id/items', () => {
    it('adds items at the end (201), in the order given', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      db.lists.addItems(list.id, ['Du lait']);
      const response = await app.inject({
        method: 'POST',
        url: `/lists/${list.id}/items`,
        headers: authHeaders,
        payload: { items: [' 6 œufs ', 'Pain'] },
      });
      expect(response.statusCode).toBe(201);
      const { items } = listItemsAddResponseSchema.parse(response.json());
      expect(items.map((item) => item.text)).toEqual(['6 œufs', 'Pain']);
      expect(items[0]?.listId).toBe(list.id);
      const detail = listDetailResponseSchema.parse(
        (
          await app.inject({ method: 'GET', url: `/lists/${list.id}`, headers: authHeaders })
        ).json(),
      );
      expect(detail.items.map((item) => item.text)).toEqual(['Du lait', '6 œufs', 'Pain']);
    });

    it('gives back the item still to do instead of a second copy: a retry adds nothing twice (#538)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const add = async (text: string) => {
        const response = await app.inject({
          method: 'POST',
          url: `/lists/${list.id}/items`,
          headers: authHeaders,
          payload: { items: [text] },
        });
        expect(response.statusCode).toBe(201);
        return listItemsAddResponseSchema.parse(response.json()).items;
      };
      // Saved, but its answer came too late: « Réessayer » sends it again.
      const [first] = await add('Du lait');
      const [again] = await add(' du  LAIT ');
      expect(again).toEqual(first);
      expect(db.lists.get(list.id)?.items).toHaveLength(1);
    });

    it('refuses a body without a text (400)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      for (const payload of [{}, { items: [] }, { items: [''] }, { items: 'lait' }]) {
        const response = await app.inject({
          method: 'POST',
          url: `/lists/${list.id}/items`,
          headers: authHeaders,
          payload,
        });
        expect(response.statusCode).toBe(400);
        expectError(response.json(), 'invalid_request', INVALID_TEXT);
      }
    });

    it('refuses an addition past the ceiling, entirely (409)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      db.lists.addItems(
        list.id,
        Array.from({ length: MAX_LIST_ITEMS_PER_LIST - 1 }, (_, index) => `x${String(index)}`),
      );
      const response = await app.inject({
        method: 'POST',
        url: `/lists/${list.id}/items`,
        headers: authHeaders,
        payload: { items: ['Du lait', 'Pain'] },
      });
      expect(response.statusCode).toBe(409);
      expectError(response.json(), 'conflict', ITEMS_OVERFLOW);
      expect(db.lists.get(list.id)?.items).toHaveLength(MAX_LIST_ITEMS_PER_LIST - 1);
    });

    it('refuses more items in one body than a list holds, with the overflow message (409)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const response = await app.inject({
        method: 'POST',
        url: `/lists/${list.id}/items`,
        headers: authHeaders,
        payload: { items: Array.from({ length: MAX_LIST_ITEMS_PER_LIST + 1 }, () => 'x') },
      });
      expect(response.statusCode).toBe(409);
      expectError(response.json(), 'conflict', ITEMS_OVERFLOW);
      expect(db.lists.get(list.id)?.items).toHaveLength(0);
    });

    it('refuses an addition into a full list (409)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      db.lists.addItems(
        list.id,
        Array.from({ length: MAX_LIST_ITEMS_PER_LIST }, (_, index) => `x${String(index)}`),
      );
      const response = await app.inject({
        method: 'POST',
        url: `/lists/${list.id}/items`,
        headers: authHeaders,
        payload: { items: ['Du lait'] },
      });
      expect(response.statusCode).toBe(409);
      expectError(response.json(), 'conflict', ITEMS_FULL);
    });

    it('refuses an addition to an unknown list (404)', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'POST',
        url: `/lists/${UNKNOWN_ID}/items`,
        headers: authHeaders,
        payload: { items: ['Du lait'] },
      });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', LIST_NOT_FOUND);
    });

    it('cleans the invisible characters of the texts it adds (201)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const response = await app.inject({
        method: 'POST',
        url: `/lists/${list.id}/items`,
        headers: authHeaders,
        payload: { items: ['du\u200Blait\n'] },
      });
      expect(response.statusCode).toBe(201);
      expect(listItemsAddResponseSchema.parse(response.json()).items[0]?.text).toBe('dulait');
    });
  });

  describe('PATCH /lists/:id/items/:itemId', () => {
    it('changes the text of an item (200), its state kept', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const [item] = db.lists.addItems(list.id, ['Du lait']);
      if (item === undefined) throw new Error('No item.');
      const response = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${item.id}`,
        headers: authHeaders,
        payload: { text: ' Lait demi-écrémé ' },
      });
      expect(response.statusCode).toBe(200);
      expect(listItemSchema.parse(response.json())).toMatchObject({
        id: item.id,
        text: 'Lait demi-écrémé',
        checked: false,
      });
    });

    it('changes the aisle of an item, or takes it away (200), its text kept (#598)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const [item] = db.lists.addItems(list.id, ['Du lait']);
      if (item === undefined) throw new Error('No item.');
      const patch = (payload: object) =>
        app.inject({
          method: 'PATCH',
          url: `/lists/${list.id}/items/${item.id}`,
          headers: authHeaders,
          payload,
        });
      const set = await patch({ aisle: 'dairy' });
      expect(set.statusCode).toBe(200);
      expect(listItemSchema.parse(set.json())).toMatchObject({ text: 'Du lait', aisle: 'dairy' });
      const both = await patch({ text: 'Lait entier', aisle: 'drinks' });
      expect(listItemSchema.parse(both.json())).toMatchObject({
        text: 'Lait entier',
        aisle: 'drinks',
      });
      const removed = await patch({ aisle: null });
      expect(listItemSchema.parse(removed.json())).toMatchObject({
        text: 'Lait entier',
        aisle: null,
      });
      expect(db.lists.get(list.id)?.items[0]).toMatchObject({ text: 'Lait entier', aisle: null });
    });

    it('refuses an unknown aisle (400), and changes nothing', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const [item] = db.lists.addItems(list.id, ['Du lait']);
      if (item === undefined) throw new Error('No item.');
      const response = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${item.id}`,
        headers: authHeaders,
        payload: { text: 'Lait entier', aisle: 'rayon' },
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', 'Rayon inconnu.');
      expect(db.lists.get(list.id)?.items[0]).toMatchObject({ text: 'Du lait', aisle: null });
    });

    it('gives the aisle of the items in the detail of a list (#598)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      db.lists.addItems(list.id, [{ text: 'Crème', aisle: 'dairy' }, 'Dentifrice']);
      const response = await app.inject({
        method: 'GET',
        url: `/lists/${list.id}`,
        headers: authHeaders,
      });
      const { items } = listDetailResponseSchema.parse(response.json());
      expect(items.map(({ text, aisle }) => [text, aisle])).toEqual([
        ['Crème', 'dairy'],
        ['Dentifrice', null],
      ]);
    });

    it('refuses an invalid text (400), an unknown item (404)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const [item] = db.lists.addItems(list.id, ['Du lait']);
      if (item === undefined) throw new Error('No item.');
      const invalid = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${item.id}`,
        headers: authHeaders,
        payload: { text: ' ' },
      });
      expect(invalid.statusCode).toBe(400);
      expectError(invalid.json(), 'invalid_request', INVALID_TEXT);
      const unknown = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${UNKNOWN_ID}`,
        headers: authHeaders,
        payload: { text: 'X' },
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', ITEM_NOT_FOUND);
    });

    it('refuses a bad identifier of item (400), then an unknown list (404)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const bad = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/not-a-uuid`,
        headers: authHeaders,
        payload: { text: 'X' },
      });
      expect(bad.statusCode).toBe(400);
      expectError(bad.json(), 'invalid_request', "Identifiant d'élément invalide.");
      const unknown = await app.inject({
        method: 'PATCH',
        url: `/lists/${UNKNOWN_ID}/items/${UNKNOWN_ID}`,
        headers: authHeaders,
        payload: { text: 'X' },
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', LIST_NOT_FOUND);
    });
  });

  describe('PATCH /lists/:id/items/:itemId/checked', () => {
    it('checks an item (200), then unchecks it at the end of the to-do ones', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const [first, second] = db.lists.addItems(list.id, ['Du lait', 'Pain']);
      if (first === undefined || second === undefined) throw new Error('No item.');
      const checked = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${first.id}/checked`,
        headers: authHeaders,
        payload: { checked: true },
      });
      expect(checked.statusCode).toBe(200);
      const item = listItemSchema.parse(checked.json());
      expect(item.checked).toBe(true);
      expect(item.checkedAt).not.toBeNull();
      let detail = listDetailResponseSchema.parse(
        (
          await app.inject({ method: 'GET', url: `/lists/${list.id}`, headers: authHeaders })
        ).json(),
      );
      expect(detail.items.map((entry) => entry.text)).toEqual(['Pain', 'Du lait']);
      const unchecked = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${first.id}/checked`,
        headers: authHeaders,
        payload: { checked: false },
      });
      expect(unchecked.statusCode).toBe(200);
      expect(listItemSchema.parse(unchecked.json())).toMatchObject({
        checked: false,
        checkedAt: null,
      });
      detail = listDetailResponseSchema.parse(
        (
          await app.inject({ method: 'GET', url: `/lists/${list.id}`, headers: authHeaders })
        ).json(),
      );
      expect(detail.items.map((entry) => entry.text)).toEqual(['Pain', 'Du lait']);
    });

    it('says what a check of « Courses » put in the pantry, and what the uncheck took back', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const [eggs, soap] = db.lists.addItems(list.id, [
        { text: '4 œufs', aisle: 'dairy' },
        { text: 'Savon', aisle: 'hygiene' },
      ]);
      if (eggs === undefined || soap === undefined) throw new Error('No item.');
      const check = (id: string, checked: boolean) =>
        app.inject({
          method: 'PATCH',
          url: `/lists/${list.id}/items/${id}/checked`,
          headers: authHeaders,
          payload: { checked },
        });
      const checked = await check(eggs.id, true);
      expect(checked.statusCode).toBe(200);
      expect(listItemCheckedResponseSchema.parse(checked.json())).toMatchObject({
        id: eggs.id,
        checked: true,
        pantry: { action: 'added', name: 'œufs', place: 'fridge', quantity: 4, unit: null },
      });
      expect(db.pantry.list()).toMatchObject([{ name: 'œufs', quantity: 4 }]);
      const unchecked = await check(eggs.id, false);
      expect(listItemCheckedResponseSchema.parse(unchecked.json()).pantry).toEqual({
        action: 'removed',
        name: 'œufs',
        place: 'fridge',
        quantity: 4,
        unit: null,
      });
      expect(db.pantry.list()).toEqual([]);
      // The bathroom stays out of the pantry.
      const other = await check(soap.id, true);
      expect(listItemCheckedResponseSchema.parse(other.json()).pantry).toBeNull();
      expect(db.pantry.list()).toEqual([]);
    });

    it('refuses a body without a boolean (400), an unknown item (404)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const [item] = db.lists.addItems(list.id, ['Du lait']);
      if (item === undefined) throw new Error('No item.');
      const invalid = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${item.id}/checked`,
        headers: authHeaders,
        payload: { checked: 'oui' },
      });
      expect(invalid.statusCode).toBe(400);
      expectError(invalid.json(), 'invalid_request', 'La case à cocher doit être vraie ou fausse.');
      const unknown = await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${UNKNOWN_ID}/checked`,
        headers: authHeaders,
        payload: { checked: true },
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', ITEM_NOT_FOUND);
      const unknownList = await app.inject({
        method: 'PATCH',
        url: `/lists/${UNKNOWN_ID}/items/${UNKNOWN_ID}/checked`,
        headers: authHeaders,
        payload: { checked: true },
      });
      expect(unknownList.statusCode).toBe(404);
      expectError(unknownList.json(), 'not_found', LIST_NOT_FOUND);
    });
  });

  describe('DELETE /lists/:id/items/:itemId', () => {
    it('removes an item (204)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const [first] = db.lists.addItems(list.id, ['Du lait', 'Pain']);
      if (first === undefined) throw new Error('No item.');
      const response = await app.inject({
        method: 'DELETE',
        url: `/lists/${list.id}/items/${first.id}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(204);
      expect(db.lists.get(list.id)?.items.map((item) => item.text)).toEqual(['Pain']);
    });

    it('refuses an unknown item (404), an unknown list (404), an item of another list (404)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const response = await app.inject({
        method: 'DELETE',
        url: `/lists/${list.id}/items/${UNKNOWN_ID}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', ITEM_NOT_FOUND);
      const unknownList = await app.inject({
        method: 'DELETE',
        url: `/lists/${UNKNOWN_ID}/items/${UNKNOWN_ID}`,
        headers: authHeaders,
      });
      expect(unknownList.statusCode).toBe(404);
      expectError(unknownList.json(), 'not_found', LIST_NOT_FOUND);
    });

    it('refuses an item of another list, and leaves it in place (404)', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const here = db.lists.create('Courses');
      const there = db.lists.create('Bricolage');
      const [secret] = db.lists.addItems(there.id, ['Secret zqxjkv']);
      if (secret === undefined) throw new Error('No item.');
      const response = await app.inject({
        method: 'DELETE',
        url: `/lists/${here.id}/items/${secret.id}`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', ITEM_NOT_FOUND);
      expect(db.lists.get(there.id)?.items.map((item) => item.text)).toEqual(['Secret zqxjkv']);
    });
  });

  describe('DELETE /lists/:id/checked', () => {
    it('empties the checked ones (204), the to-do ones untouched', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const list = db.lists.create('Courses');
      const items = db.lists.addItems(list.id, ['Du lait', 'Pain', 'Beurre']);
      db.lists.setItemChecked(list.id, items[0]?.id ?? '', true);
      db.lists.setItemChecked(list.id, items[1]?.id ?? '', true);
      const response = await app.inject({
        method: 'DELETE',
        url: `/lists/${list.id}/checked`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(204);
      const detail = listDetailResponseSchema.parse(
        (
          await app.inject({ method: 'GET', url: `/lists/${list.id}`, headers: authHeaders })
        ).json(),
      );
      expect(detail.items.map((item) => item.text)).toEqual(['Beurre']);
    });

    it('refuses an unknown list (404)', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'DELETE',
        url: `/lists/${UNKNOWN_ID}/checked`,
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', LIST_NOT_FOUND);
    });
  });

  describe('an item of another list, asked from the wrong one', () => {
    it('gives 404 on a change of text, a check and leaves it in place', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const here = db.lists.create('Courses');
      const there = db.lists.create('Bricolage');
      const [secret] = db.lists.addItems(there.id, ['Du lait secret']);
      if (secret === undefined) throw new Error('No item.');
      const base = `/lists/${here.id}/items/${secret.id}`;
      const text = await app.inject({
        method: 'PATCH',
        url: base,
        headers: authHeaders,
        payload: { text: 'X' },
      });
      expect(text.statusCode).toBe(404);
      expectError(text.json(), 'not_found', ITEM_NOT_FOUND);
      const checked = await app.inject({
        method: 'PATCH',
        url: `${base}/checked`,
        headers: authHeaders,
        payload: { checked: true },
      });
      expect(checked.statusCode).toBe(404);
      expect(db.lists.get(there.id)?.items).toMatchObject([
        { text: 'Du lait secret', checked: false },
      ]);
    });
  });

  describe('the updatedAt of the list', () => {
    it('advances on a check, an uncheck, a change of text, a removal and emptying the checked ones', async () => {
      let clock = 1_000;
      const { app, db, authHeaders } = await buildTestApp({
        dbOptions: { now: () => (clock += 10) },
      });
      const list = db.lists.create('Courses');
      const added = db.lists.addItems(list.id, ['Du lait', 'Pain']);
      const first = added[0];
      const second = added[1];
      if (first === undefined || second === undefined) throw new Error('No item.');
      const updatedAt = async (): Promise<number> => {
        const response = await app.inject({
          method: 'GET',
          url: `/lists/${list.id}`,
          headers: authHeaders,
        });
        return Date.parse(listDetailResponseSchema.parse(response.json()).list.updatedAt);
      };
      const start = await updatedAt();

      await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${first.id}/checked`,
        headers: authHeaders,
        payload: { checked: true },
      });
      const checked = await updatedAt();
      expect(checked).toBeGreaterThan(start);

      await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${first.id}/checked`,
        headers: authHeaders,
        payload: { checked: false },
      });
      expect(await updatedAt()).toBeGreaterThan(checked);

      const afterUncheck = await updatedAt();
      await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${first.id}`,
        headers: authHeaders,
        payload: { text: 'Lait demi-écrémé' },
      });
      const changed = await updatedAt();
      expect(changed).toBeGreaterThan(afterUncheck);

      await app.inject({
        method: 'DELETE',
        url: `/lists/${list.id}/items/${second.id}`,
        headers: authHeaders,
      });
      const removed = await updatedAt();
      expect(removed).toBeGreaterThan(changed);

      await app.inject({
        method: 'PATCH',
        url: `/lists/${list.id}/items/${first.id}/checked`,
        headers: authHeaders,
        payload: { checked: true },
      });
      const checkedAgain = await updatedAt();
      expect(checkedAgain).toBeGreaterThan(removed);
      await app.inject({
        method: 'DELETE',
        url: `/lists/${list.id}/checked`,
        headers: authHeaders,
      });
      expect(await updatedAt()).toBeGreaterThan(checkedAgain);
    });
  });

  it('keeps nothing of the contents in the logs', async () => {
    const lines: string[] = [];
    const { app, authHeaders } = await buildTestApp({
      logLevel: 'info',
      loggerStream: { write: (line) => void lines.push(line) },
    });
    const created = await app.inject({
      method: 'POST',
      url: '/lists',
      headers: authHeaders,
      payload: { name: 'Courses secrètes zqxjkv' },
    });
    const list: { id: string } = created.json();
    await app.inject({
      method: 'POST',
      url: `/lists/${list.id}/items`,
      headers: authHeaders,
      payload: { items: ['Du lait secret zqxjkv'] },
    });
    // The same name, without case nor accents: a refusal, whose message must stay out too.
    const taken = await app.inject({
      method: 'POST',
      url: '/lists',
      headers: authHeaders,
      payload: { name: 'courses secrètes zqxjkv' },
    });
    expect(taken.statusCode).toBe(409);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain('zqxjkv');
  });
});
