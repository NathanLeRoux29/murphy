import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addDays,
  apiErrorSchema,
  DEFAULT_MEAL_SETTINGS,
  MAX_LIST_ITEMS_PER_LIST,
  mealSettingsSchema,
  mealShoppingAddResponseSchema,
  mealShoppingResponseSchema,
  mealSlotSchema,
  mealWeekSchema,
  weekStart,
  type RecipeContent,
} from '@murphy/shared';
import { describe, expect, it, onTestFinished } from 'vitest';
import { buildTestApp, migrationsFolder } from '../../test/helpers.js';
import { createDb, type Db } from '../db/client.js';
import { localDateTime, serverTimeZone } from '../tools/date.js';

/** Wednesday 30 December 2026 at noon UTC: the same day in any time zone of a few hours. */
const NOW = Date.UTC(2026, 11, 30, 12);
const TODAY = localDateTime(new Date(NOW), serverTimeZone()).day;
const MONDAY = weekStart(TODAY);
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

const MANUAL = { kind: 'manual' } as const;

function expectError(body: unknown, code: string, message: string, reason?: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({
    code,
    message,
    ...(reason === undefined ? {} : { reason }),
  });
}

function content(overrides: Partial<RecipeContent> = {}): RecipeContent {
  return {
    title: 'Curry de poulet',
    servings: 2,
    prepMinutes: 15,
    cookMinutes: 20,
    category: 'main',
    ingredients: [
      { quantity: 300, unit: 'g', name: 'blancs de poulet', detail: null },
      { quantity: 20, unit: 'cl', name: 'lait de coco', detail: null },
      { quantity: null, unit: null, name: 'sel', detail: null },
    ],
    steps: [{ text: 'Cuire.', durationSeconds: null }],
    ...overrides,
  };
}

async function app() {
  return buildTestApp({ dbOptions: { now: () => NOW } });
}

describe('meals routes', () => {
  it('rejects every route without the access code', async () => {
    const { app: server } = await app();
    const routes = [
      ['GET', '/meals/week'],
      ['PUT', `/meals/slots/${TODAY}/dinner`],
      ['PATCH', `/meals/slots/${TODAY}/dinner`],
      ['DELETE', `/meals/slots/${TODAY}/dinner`],
      ['GET', '/meals/shopping'],
      ['POST', '/meals/shopping'],
      ['GET', '/meals/settings'],
      ['PUT', '/meals/settings'],
    ] as const;
    for (const [method, url] of routes) {
      const response = await server.inject({ method, url });
      expect(response.statusCode).toBe(401);
    }
  });

  describe('GET /meals/week', () => {
    it('gives the current week without a day, and the week of any day given', async () => {
      const { app: server, db, authHeaders } = await app();
      db.meals.put(TODAY, 'dinner', { text: 'Resto' });
      const current = await server.inject({
        method: 'GET',
        url: '/meals/week',
        headers: authHeaders,
      });
      expect(current.statusCode).toBe(200);
      const week = mealWeekSchema.parse(current.json());
      expect(week.start).toBe(MONDAY);
      expect(week.slots.map(({ date, text }) => [date, text])).toEqual([[TODAY, 'Resto']]);

      const next = await server.inject({
        method: 'GET',
        url: `/meals/week?start=${addDays(MONDAY, 9)}`,
        headers: authHeaders,
      });
      expect(mealWeekSchema.parse(next.json())).toEqual({ start: addDays(MONDAY, 7), slots: [] });
    });

    it('refuses a week whose Monday falls before 1970 (400)', async () => {
      const { app: server, authHeaders } = await app();
      // Thursday 1 January 1970: its Monday is in 1969.
      for (const url of ['/meals/week?start=1970-01-01', '/meals/shopping?start=1970-01-01']) {
        const response = await server.inject({ method: 'GET', url, headers: authHeaders });
        expect(response.statusCode).toBe(400);
        expectError(response.json(), 'invalid_request', 'Le jour doit être une date AAAA-MM-JJ.');
      }
      const first = await server.inject({
        method: 'GET',
        url: '/meals/week?start=1970-01-05',
        headers: authHeaders,
      });
      expect(mealWeekSchema.parse(first.json()).start).toBe('1970-01-05');
    });

    it('refuses a day it cannot read (400)', async () => {
      const { app: server, authHeaders } = await app();
      const response = await server.inject({
        method: 'GET',
        url: '/meals/week?start=demain',
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(400);
      expectError(response.json(), 'invalid_request', 'Le jour doit être une date AAAA-MM-JJ.');
    });
  });

  describe('PUT /meals/slots/:date/:meal', () => {
    it('fills a slot with a recipe, a text or leftovers (200)', async () => {
      const { app: server, db, authHeaders } = await app();
      const curry = db.recipes.create(content(), MANUAL);
      const put = (date: string, meal: string, payload: object) =>
        server.inject({
          method: 'PUT',
          url: `/meals/slots/${date}/${meal}`,
          headers: authHeaders,
          payload,
        });

      const recipe = await put(TODAY, 'lunch', { recipeId: curry.id, servings: 2 });
      expect(recipe.statusCode).toBe(200);
      const origin = mealSlotSchema.parse(recipe.json());
      expect(origin.recipe).toMatchObject({ id: curry.id, servings: 2 });

      const text = await put(TODAY, 'dinner', { text: 'Pizza' });
      expect(mealSlotSchema.parse(text.json()).text).toBe('Pizza');

      const leftovers = await put(addDays(TODAY, 1), 'lunch', {
        leftoversOf: origin.id,
        servings: 2,
      });
      expect(mealSlotSchema.parse(leftovers.json()).leftoversOf).toMatchObject({
        slotId: origin.id,
        servings: 2,
      });
      expect(db.meals.slot(TODAY, 'lunch')?.leftoverServings).toBe(2);
    });

    it('refuses an invalid day, meal or body (400)', async () => {
      const { app: server, authHeaders } = await app();
      const put = (url: string, payload: object) =>
        server.inject({ method: 'PUT', url, headers: authHeaders, payload });
      const day = await put('/meals/slots/2026-02-30/dinner', { text: 'Resto' });
      expect(day.statusCode).toBe(400);
      expectError(
        day.json(),
        'invalid_request',
        'Le jour doit être une date AAAA-MM-JJ, et le repas « lunch » ou « dinner ».',
      );
      const meal = await put(`/meals/slots/${TODAY}/brunch`, { text: 'Resto' });
      expect(meal.statusCode).toBe(400);
      const body = await put(`/meals/slots/${TODAY}/dinner`, { text: 'Resto', servings: 2 });
      expect(body.statusCode).toBe(400);
      expectError(
        body.json(),
        'invalid_request',
        "Une case porte une recette du carnet (avec de 1 à 50 parts), un texte de 1 à 120 caractères, ou les restes d'un autre repas.",
      );
    });

    it('refuses a day beyond next week or older than the history (400)', async () => {
      const { app: server, authHeaders } = await app();
      const put = (date: string) =>
        server.inject({
          method: 'PUT',
          url: `/meals/slots/${date}/dinner`,
          headers: authHeaders,
          payload: { text: 'Resto' },
        });
      const message =
        "Les repas se prévoient jusqu'à la fin de la semaine prochaine, et sur les 400 derniers jours.";
      expect((await put(addDays(MONDAY, 13))).statusCode).toBe(200);
      const beyond = await put(addDays(MONDAY, 14));
      expect(beyond.statusCode).toBe(400);
      expectError(beyond.json(), 'invalid_request', message);
      expect((await put(addDays(TODAY, -400))).statusCode).toBe(200);
      const older = await put(addDays(TODAY, -401));
      expect(older.statusCode).toBe(400);
      expectError(older.json(), 'invalid_request', message);
    });

    it('refuses an unknown recipe (404) and leftovers out of reach (409)', async () => {
      const { app: server, db, authHeaders } = await app();
      const unknown = await server.inject({
        method: 'PUT',
        url: `/meals/slots/${TODAY}/dinner`,
        headers: authHeaders,
        payload: { recipeId: UNKNOWN_ID },
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', 'Recette introuvable.');
      const pizza = db.meals.put(addDays(TODAY, -5), 'dinner', { text: 'Pizza' });
      const far = await server.inject({
        method: 'PUT',
        url: `/meals/slots/${TODAY}/dinner`,
        headers: authHeaders,
        payload: { leftoversOf: pizza.id },
      });
      expect(far.statusCode).toBe(409);
      expectError(
        far.json(),
        'conflict',
        "Les restes viennent d'un repas des 3 jours d'avant, ou du midi pour le soir du même jour.",
      );
    });

    it('replaces a meal with leftovers only when asked to (409, then 200)', async () => {
      const { app: server, db, authHeaders } = await app();
      const origin = db.meals.put(TODAY, 'lunch', { text: 'Pizza' });
      db.meals.put(TODAY, 'dinner', { leftoversOf: origin.id });
      const refused = await server.inject({
        method: 'PUT',
        url: `/meals/slots/${TODAY}/lunch`,
        headers: authHeaders,
        payload: { text: 'Cantine' },
      });
      expect(refused.statusCode).toBe(409);
      expectError(
        refused.json(),
        'conflict',
        'Ce repas a des restes prévus plus tard : confirme pour les retirer aussi.',
        'has_leftovers',
      );
      const replaced = await server.inject({
        method: 'PUT',
        url: `/meals/slots/${TODAY}/lunch?withLeftovers=true`,
        headers: authHeaders,
        payload: { text: 'Cantine' },
      });
      expect(replaced.statusCode).toBe(200);
      expect(db.meals.slot(TODAY, 'dinner')).toBeUndefined();
    });
  });

  describe('PATCH /meals/slots/:date/:meal', () => {
    it('changes the servings (200), refuses them on a text (409) or an empty slot (404)', async () => {
      const { app: server, db, authHeaders } = await app();
      const curry = db.recipes.create(content(), MANUAL);
      db.meals.put(TODAY, 'dinner', { recipeId: curry.id, servings: 2 });
      db.meals.put(TODAY, 'lunch', { text: 'Cantine' });
      const patch = (meal: string, payload: object) =>
        server.inject({
          method: 'PATCH',
          url: `/meals/slots/${TODAY}/${meal}`,
          headers: authHeaders,
          payload,
        });

      const changed = await patch('dinner', { servings: 4 });
      expect(changed.statusCode).toBe(200);
      expect(mealSlotSchema.parse(changed.json()).recipe?.servings).toBe(4);
      const text = await patch('lunch', { servings: 4 });
      expect(text.statusCode).toBe(409);
      expectError(text.json(), 'conflict', 'Un repas sans recette n’a pas de parts.');
      const invalid = await patch('dinner', { servings: 0 });
      expect(invalid.statusCode).toBe(400);
      expectError(
        invalid.json(),
        'invalid_request',
        'Le nombre de parts doit être un entier de 1 à 50.',
      );
      db.meals.clear(TODAY, 'dinner', false);
      const empty = await patch('dinner', { servings: 4 });
      expect(empty.statusCode).toBe(404);
      expectError(empty.json(), 'not_found', 'Cette case est vide.');
    });
  });

  describe('DELETE /meals/slots/:date/:meal', () => {
    it('empties a slot (204), and says when it is empty (404)', async () => {
      const { app: server, db, authHeaders } = await app();
      db.meals.put(TODAY, 'dinner', { text: 'Resto' });
      const url = `/meals/slots/${TODAY}/dinner`;
      const removed = await server.inject({ method: 'DELETE', url, headers: authHeaders });
      expect(removed.statusCode).toBe(204);
      const again = await server.inject({ method: 'DELETE', url, headers: authHeaders });
      expect(again.statusCode).toBe(404);
      expectError(again.json(), 'not_found', 'Cette case est vide.');
    });

    it('refuses a slot with leftovers (409), unless asked with them (204)', async () => {
      const { app: server, db, authHeaders } = await app();
      const origin = db.meals.put(TODAY, 'lunch', { text: 'Pizza' });
      db.meals.put(TODAY, 'dinner', { leftoversOf: origin.id });
      const url = `/meals/slots/${TODAY}/lunch`;
      const refused = await server.inject({ method: 'DELETE', url, headers: authHeaders });
      expect(refused.statusCode).toBe(409);
      expect(apiErrorSchema.parse(refused.json()).error.reason).toBe('has_leftovers');
      expect(db.meals.slot(TODAY, 'lunch')).toBeDefined();
      const removed = await server.inject({
        method: 'DELETE',
        url: `${url}?withLeftovers=true`,
        headers: authHeaders,
      });
      expect(removed.statusCode).toBe(204);
      expect(db.meals.week(MONDAY).slots).toEqual([]);
    });
  });

  describe('GET /meals/shopping', () => {
    it('adds the ingredients of the week from today, each with its aisle and whether one has it', async () => {
      const { app: server, db, authHeaders } = await app();
      const curry = db.recipes.create(content(), MANUAL);
      const soup = db.recipes.create(
        content({
          title: 'Soupe',
          servings: 4,
          ingredients: [{ quantity: 25, unit: 'cl', name: 'lait de coco', detail: null }],
        }),
        MANUAL,
      );
      // Yesterday is past; today counts its leftovers.
      db.meals.put(addDays(TODAY, -1), 'dinner', { recipeId: soup.id, servings: 4 });
      const origin = db.meals.put(TODAY, 'dinner', { recipeId: curry.id, servings: 2 });
      db.meals.put(addDays(TODAY, 1), 'lunch', { leftoversOf: origin.id, servings: 2 });
      db.meals.put(addDays(TODAY, 1), 'dinner', { recipeId: soup.id, servings: 4 });

      const response = await server.inject({
        method: 'GET',
        url: '/meals/shopping',
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(200);
      expect(mealShoppingResponseSchema.parse(response.json())).toEqual({
        start: MONDAY,
        from: TODAY,
        meals: 2,
        needs: [
          {
            quantity: 600,
            unit: 'g',
            name: 'blancs de poulet',
            aisle: 'butcher',
            from: ['Curry de poulet'],
            staple: false,
            stock: null,
          },
          {
            quantity: 65,
            unit: 'cl',
            name: 'lait de coco',
            aisle: 'grocery',
            from: ['Curry de poulet', 'Soupe'],
            staple: false,
            stock: null,
          },
          {
            quantity: null,
            unit: null,
            name: 'sel',
            aisle: 'grocery',
            from: ['Curry de poulet'],
            staple: true,
            stock: null,
          },
        ],
      });
    });

    it('says what the pantry covers of each need (#617)', async () => {
      const { app: server, db, authHeaders } = await app();
      const curry = db.recipes.create(content(), MANUAL);
      db.meals.put(TODAY, 'dinner', { recipeId: curry.id, servings: 4 });
      db.pantry.add({
        name: 'blanc de poulet',
        quantity: 1,
        unit: 'kg',
        place: 'freezer',
        expiresOn: null,
      });
      db.pantry.add({
        name: 'lait de coco',
        quantity: 20,
        unit: 'cl',
        place: 'pantry',
        expiresOn: null,
      });
      const response = await server.inject({
        method: 'GET',
        url: '/meals/shopping',
        headers: authHeaders,
      });
      const { needs } = mealShoppingResponseSchema.parse(response.json());
      expect(needs.map(({ name, stock }) => [name, stock])).toEqual([
        ['blancs de poulet', { covered: true, have: { quantity: 1, unit: 'kg' } }],
        [
          'lait de coco',
          {
            covered: false,
            have: { quantity: 20, unit: 'cl' },
            toBuy: { quantity: 20, unit: 'cl' },
          },
        ],
        ['sel', null],
      ]);
    });

    it('covers the week and the first day asked, never before the Monday', async () => {
      const { app: server, db, authHeaders } = await app();
      const curry = db.recipes.create(content(), MANUAL);
      db.meals.put(addDays(MONDAY, 7), 'dinner', { recipeId: curry.id, servings: 2 });
      const response = await server.inject({
        method: 'GET',
        url: `/meals/shopping?start=${addDays(MONDAY, 7)}&from=${MONDAY}`,
        headers: authHeaders,
      });
      const shopping = mealShoppingResponseSchema.parse(response.json());
      expect(shopping).toMatchObject({
        start: addDays(MONDAY, 7),
        from: addDays(MONDAY, 7),
        meals: 1,
      });
      expect(shopping.needs).toHaveLength(3);
    });

    it('refuses a day it cannot read (400)', async () => {
      const { app: server, authHeaders } = await app();
      const response = await server.inject({
        method: 'GET',
        url: '/meals/shopping?from=hier',
        headers: authHeaders,
      });
      expect(response.statusCode).toBe(400);
    });
  });

  describe('POST /meals/shopping', () => {
    const post = (
      server: Awaited<ReturnType<typeof app>>['app'],
      headers: Record<string, string>,
      items: object[],
    ) => server.inject({ method: 'POST', url: '/meals/shopping', headers, payload: { items } });

    it('creates the list « Courses » when there is none, and adds the items with their aisle', async () => {
      const { app: server, db, authHeaders } = await app();
      const response = await post(server, authHeaders, [
        { quantity: 600, unit: 'g', name: 'blancs de poulet', aisle: 'butcher' },
        { quantity: null, unit: null, name: 'sel', aisle: null },
      ]);
      expect(response.statusCode).toBe(200);
      const { listId, added, updated } = mealShoppingAddResponseSchema.parse(response.json());
      expect({ added, updated }).toEqual({ added: 2, updated: 0 });
      const detail = db.lists.get(listId);
      expect(detail?.list.name).toBe('Courses');
      expect(detail?.items.map(({ text, aisle }) => [text, aisle])).toEqual([
        ['600 g blancs de poulet', 'butcher'],
        ['sel', null],
      ]);
    });

    it('finds the list whatever its case or accents, and adds to its items still to do', async () => {
      const { app: server, db, authHeaders } = await app();
      const list = db.lists.create('courses');
      db.lists.addItems(list.id, ['200 g farine', 'Dentifrice', '1 l lait']);
      const lait = db.lists.get(list.id)?.items[2];
      if (lait === undefined) throw new Error('No item.');
      // Checked: bought already, never added to.
      db.lists.setItemChecked(list.id, lait.id, true);

      const response = await post(server, authHeaders, [
        { quantity: 300, unit: 'g', name: 'Farine', aisle: 'grocery' },
        { quantity: 50, unit: 'cl', name: 'lait', aisle: 'dairy' },
        { quantity: 3, unit: null, name: 'œufs', aisle: 'dairy' },
        { quantity: 2, unit: null, name: 'œufs', aisle: 'dairy' },
      ]);
      const { listId, added, updated } = mealShoppingAddResponseSchema.parse(response.json());
      expect(listId).toBe(list.id);
      expect({ added, updated }).toEqual({ added: 2, updated: 1 });
      expect(
        db.lists.get(list.id)?.items.map(({ text, aisle, checked }) => [text, aisle, checked]),
      ).toEqual([
        ['500 g farine', 'grocery', false],
        ['Dentifrice', null, false],
        ['50 cl lait', 'dairy', false],
        ['5 œufs', 'dairy', false],
        ['1 l lait', null, true],
      ]);
    });

    it('adds nothing beyond the ceiling of a list (409), and changes nothing', async () => {
      const { app: server, db, authHeaders } = await app();
      const list = db.lists.create('Courses');
      db.lists.addItems(
        list.id,
        Array.from(
          { length: MAX_LIST_ITEMS_PER_LIST - 1 },
          (_, index) => `${String(index + 1)} g truc${String(index)}`,
        ),
      );
      db.lists.addItems(list.id, ['200 g farine']);
      const response = await post(server, authHeaders, [
        { quantity: 300, unit: 'g', name: 'farine', aisle: null },
        { quantity: 1, unit: null, name: 'citron', aisle: null },
      ]);
      expect(response.statusCode).toBe(409);
      expectError(
        response.json(),
        'conflict',
        "Cette liste est pleine (300 éléments) : supprime d'abord des éléments.",
      );
      expect(db.lists.get(list.id)?.items.some(({ text }) => text === '200 g farine')).toBe(true);
    });

    it('refuses an invalid body (400)', async () => {
      const { app: server, authHeaders } = await app();
      for (const items of [
        [],
        [{ quantity: -1, unit: null, name: 'sel', aisle: null }],
        [{ name: '' }],
      ]) {
        const response = await post(server, authHeaders, items);
        expect(response.statusCode).toBe(400);
      }
    });
  });

  describe('/meals/settings', () => {
    it('reads the settings by default, writes and reads them back', async () => {
      const { app: server, authHeaders } = await app();
      const read = await server.inject({
        method: 'GET',
        url: '/meals/settings',
        headers: authHeaders,
      });
      expect(mealSettingsSchema.parse(read.json())).toEqual(DEFAULT_MEAL_SETTINGS);
      const changed = {
        prepareWeek: { enabled: true, day: 5, time: '19:00' },
        beforeCooking: { enabled: true, time: '17:45' },
        defaultServings: 4,
      };
      const written = await server.inject({
        method: 'PUT',
        url: '/meals/settings',
        headers: authHeaders,
        payload: changed,
      });
      expect(written.statusCode).toBe(200);
      expect(written.json()).toEqual(changed);
      const again = await server.inject({
        method: 'GET',
        url: '/meals/settings',
        headers: authHeaders,
      });
      expect(again.json()).toEqual(changed);
    });

    it('refuses invalid settings (400)', async () => {
      const { app: server, authHeaders } = await app();
      const response = await server.inject({
        method: 'PUT',
        url: '/meals/settings',
        headers: authHeaders,
        payload: { ...DEFAULT_MEAL_SETTINGS, defaultServings: 0 },
      });
      expect(response.statusCode).toBe(400);
    });
  });
});

describe('the history of the meals', () => {
  it('erases at the start the slots older than 400 days, the others kept', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-meals-'));
    onTestFinished(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const dbPath = path.join(dir, 'base.sqlite');
    const before: Db = createDb(dbPath, { migrationsFolder, now: () => NOW });
    before.meals.put(addDays(TODAY, -401), 'dinner', { text: 'Trop vieux' });
    before.meals.put(addDays(TODAY, -400), 'dinner', { text: 'Encore là' });
    before.close();

    const { db } = await buildTestApp({ dbPath, dbOptions: { now: () => NOW } });
    expect(db.meals.slot(addDays(TODAY, -401), 'dinner')).toBeUndefined();
    expect(db.meals.slot(addDays(TODAY, -400), 'dinner')).toMatchObject({ text: 'Encore là' });
  });
});
