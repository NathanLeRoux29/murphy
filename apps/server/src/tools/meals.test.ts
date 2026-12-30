import { addDays, mealToolResultSchema, weekStart, type RecipeContent } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import { localDateTime, serverTimeZone } from './date.js';
import {
  createMealsTool,
  MEAL_HAS_LEFTOVERS,
  MEAL_ORIGIN_EMPTY,
  MEAL_OUT_OF_REACH,
  MEAL_RECIPE_UNKNOWN,
  MAX_MEAL_CHANGES_PER_REPLY,
  MEAL_SLOT_EMPTY,
  MEAL_TOO_MANY_CHANGES,
  MEALS_TOOL_NAME,
} from './meals.js';
import { createToolRegistry, toSdkTools, type ToolContext } from './registry.js';

const NO_OPTIONS = {} as never;
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';

/** Wednesday 30 December 2026 at noon UTC: the same day in any time zone of a few hours. */
const NOW = Date.UTC(2026, 11, 30, 12);
const TODAY = localDateTime(new Date(NOW), serverTimeZone()).day;
const TOMORROW = addDays(TODAY, 1);
const MONDAY = weekStart(TODAY);
const NEXT_MONDAY = addDays(MONDAY, 7);

const CURRY: RecipeContent = {
  title: 'Curry de poulet',
  servings: 2,
  prepMinutes: 15,
  cookMinutes: 20,
  category: 'main',
  ingredients: [
    { quantity: 300, unit: 'g', name: 'blancs de poulet', detail: 'marinés la veille' },
    { quantity: 20, unit: 'cl', name: 'lait de coco', detail: null },
    { quantity: null, unit: null, name: 'sel', detail: null },
  ],
  steps: [{ text: 'Cuire 20 min.', durationSeconds: 1200 }],
};

const SOUP: RecipeContent = {
  ...CURRY,
  title: 'Soupe de potiron',
  ingredients: [{ quantity: 1, unit: 'kg', name: 'potiron', detail: null }],
  steps: [{ text: 'Mixer.', durationSeconds: null }],
};

let db: Db;
let curry: string;
let soup: string;

beforeEach(() => {
  db = createDb(':memory:', { migrationsFolder, now: () => NOW });
  curry = db.recipes.create(CURRY, { kind: 'manual' }).id;
  soup = db.recipes.create(SOUP, { kind: 'manual' }).id;
});

afterEach(() => {
  db.close();
});

const tool = createMealsTool();

function context(): ToolContext {
  return toolContext({ db, conversationId: db.conversations.create().id });
}

function run(args: unknown): Promise<unknown> {
  return toSdkTools([tool], context())[MEALS_TOOL_NAME]?.execute?.(
    args,
    NO_OPTIONS,
  ) as Promise<unknown>;
}

async function ok(args: unknown): Promise<Record<string, unknown>> {
  const result = (await run(args)) as {
    ok: boolean;
    value: Record<string, unknown>;
    error?: string;
  };
  if (!result.ok) throw new Error(`Refused: ${String(result.error)}`);
  return result.value;
}

async function refused(args: unknown): Promise<{ error: string; unchanged?: true }> {
  const result = (await run(args)) as { ok: boolean; error: string; unchanged?: true };
  if (result.ok) throw new Error('Not refused.');
  return result;
}

/** The labels of the bubble, as the reply builds them before the call runs. */
function labels(args: unknown) {
  const [wording] = tool.labels;
  return wording?.(tool.parameters.parse(args), {
    db,
    conversationId: MISSING_ID,
  });
}

/** The card the app reads: the `untrusted…` keys under their plain names. */
function card(value: unknown) {
  const plain = JSON.parse(
    JSON.stringify(value).replace(
      /"untrusted([A-Z])/g,
      (_, letter: string) => `"${letter.toLowerCase()}`,
    ),
  ) as unknown;
  return mealToolResultSchema.parse(plain);
}

describe('meals', () => {
  it('is a read tool with a card, which the registry accepts', () => {
    expect(MEALS_TOOL_NAME).toBe('meals');
    expect(tool.kind).toBe('read');
    expect(tool.resultCard).toBe('meal');
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  describe('read', () => {
    it('gives the week of today, and what to prepare ahead for today and tomorrow', async () => {
      db.meals.put(TODAY, 'dinner', { recipeId: curry, servings: 2 });
      db.meals.put(TOMORROW, 'lunch', { leftoversOf: db.meals.slot(TODAY, 'dinner')?.id ?? '' });
      db.meals.put(MONDAY, 'lunch', { text: 'Resto' });
      const value = await ok({ action: 'read' });
      expect(value).toMatchObject({ action: 'read', start: MONDAY, today: TODAY });
      expect(value['slots']).toEqual([
        expect.objectContaining({
          date: MONDAY,
          meal: 'lunch',
          kind: 'text',
          untrustedTitle: 'Resto',
        }),
        expect.objectContaining({
          date: TODAY,
          meal: 'dinner',
          kind: 'recipe',
          recipeId: curry,
          untrustedTitle: 'Curry de poulet',
          servings: 2,
          leftoverServings: 2,
        }),
        expect.objectContaining({
          date: TOMORROW,
          meal: 'lunch',
          kind: 'leftovers',
          untrustedTitle: 'Curry de poulet',
          leftoversOf: { date: TODAY, meal: 'dinner' },
          servings: 2,
        }),
      ]);
      expect(value['advancePrep']).toEqual([
        {
          date: TODAY,
          meal: 'dinner',
          untrustedTitle: 'Curry de poulet',
          untrustedLines: ['blancs de poulet : marinés la veille'],
        },
      ]);
    });

    it("gives what to prepare ahead from the day given, not the server's today", async () => {
      db.meals.put(TODAY, 'dinner', { recipeId: curry, servings: 2 });
      const fromTomorrow = await ok({ action: 'read', start: TOMORROW, day: TOMORROW });
      expect(fromTomorrow['advancePrep']).toEqual([]);
      const yesterday = addDays(TODAY, -1);
      db.meals.put(yesterday, 'dinner', { recipeId: curry, servings: 2 });
      const fromYesterday = await ok({ action: 'read', day: yesterday });
      expect(fromYesterday['advancePrep']).toEqual([
        {
          date: yesterday,
          meal: 'dinner',
          untrustedTitle: 'Curry de poulet',
          untrustedLines: ['blancs de poulet : marinés la veille'],
        },
        {
          date: TODAY,
          meal: 'dinner',
          untrustedTitle: 'Curry de poulet',
          untrustedLines: ['blancs de poulet : marinés la veille'],
        },
      ]);
    });

    it('reads the week of any day given, and carries no card', async () => {
      db.meals.put(NEXT_MONDAY, 'dinner', { recipeId: soup });
      const value = await ok({ action: 'read', start: addDays(NEXT_MONDAY, 3) });
      expect(value).toMatchObject({ start: NEXT_MONDAY, advancePrep: [] });
      expect(value['slots']).toHaveLength(1);
      expect(mealToolResultSchema.safeParse(value).success).toBe(false);
      expect(labels({ action: 'read' })).toMatchObject({ done: 'a regardé ta semaine' });
    });
  });

  describe('history', () => {
    it('gives the meals of the weeks before this one, without the leftovers', async () => {
      const past = addDays(MONDAY, -3);
      db.meals.put(past, 'dinner', { recipeId: curry });
      db.meals.put(addDays(past, 1), 'lunch', {
        leftoversOf: db.meals.slot(past, 'dinner')?.id ?? '',
      });
      db.meals.put(addDays(MONDAY, -40), 'lunch', { text: 'Raclette' });
      db.meals.put(TODAY, 'dinner', { recipeId: soup });
      const value = await ok({ action: 'history' });
      expect(value).toEqual({
        action: 'history',
        from: addDays(MONDAY, -28),
        meals: [{ date: past, meal: 'dinner', recipeId: curry, untrustedTitle: 'Curry de poulet' }],
      });
      const longer = await ok({ action: 'history', weeks: 8 });
      expect(longer['meals']).toHaveLength(2);
    });

    it('goes back 8 weeks at most', async () => {
      expect((await run({ action: 'history', weeks: 9 })) as { ok: boolean }).toMatchObject({
        ok: false,
      });
    });
  });

  describe('set', () => {
    it('fills an empty slot with a recipe, the card showing before and after', async () => {
      expect(labels({ action: 'set', date: TOMORROW, meal: 'dinner', recipeId: curry })).toEqual({
        running: 'met « Curry de poulet » jeudi soir',
        done: 'a mis « Curry de poulet » jeudi soir',
        failed: "n'a pas pu changer jeudi soir",
      });
      const value = await ok({ action: 'set', date: TOMORROW, meal: 'dinner', recipeId: curry });
      expect(card(value)).toEqual({
        action: 'changed',
        date: TOMORROW,
        meal: 'dinner',
        before: null,
        after: { kind: 'recipe', title: 'Curry de poulet', servings: 2 },
      });
      expect(db.meals.slot(TOMORROW, 'dinner')?.recipe).toMatchObject({ id: curry, servings: 2 });
    });

    it('replaces a filled slot, the card saying what stood there', async () => {
      db.meals.put(TOMORROW, 'dinner', { recipeId: soup });
      const args = { action: 'set', date: TOMORROW, meal: 'dinner', text: 'Pizza' };
      const before = labels(args);
      expect(before?.done).toBe('a mis « Pizza » jeudi soir');
      const value = await ok(args);
      // The SDK may run the call before the reply words its bubble: the same words after it.
      expect(labels(args)).toEqual(before);
      expect(card(value)).toMatchObject({
        before: { kind: 'recipe', title: 'Soupe de potiron', servings: 2 },
        after: { kind: 'text', title: 'Pizza' },
      });
    });

    it('puts the leftovers of another meal, named by its day and meal', async () => {
      db.meals.put(TODAY, 'dinner', { recipeId: curry, servings: 2 });
      const args = {
        action: 'set',
        date: TOMORROW,
        meal: 'lunch',
        leftoversOf: { date: TODAY, meal: 'dinner' },
        servings: 1,
      };
      expect(labels(args)?.done).toBe('a mis les restes de « Curry de poulet » jeudi midi');
      const value = await ok(args);
      expect(card(value).action === 'changed' && card(value)).toMatchObject({
        after: { kind: 'leftovers', title: 'Curry de poulet' },
      });
      expect(db.meals.slot(TODAY, 'dinner')?.leftoverServings).toBe(1);
    });

    it('names a day beyond the coming week by its date', () => {
      const day = addDays(NEXT_MONDAY, 6);
      expect(labels({ action: 'set', date: day, meal: 'lunch', text: 'Brunch' })?.running).toBe(
        'met « Brunch » dimanche 10 janvier midi',
      );
    });

    it('changes only the servings of the same recipe, its leftovers kept', async () => {
      db.meals.put(TODAY, 'dinner', { recipeId: curry, servings: 2 });
      db.meals.put(TOMORROW, 'lunch', { leftoversOf: db.meals.slot(TODAY, 'dinner')?.id ?? '' });
      const value = await ok({
        action: 'set',
        date: TODAY,
        meal: 'dinner',
        recipeId: curry,
        servings: 4,
      });
      // The bubble shows the servings that changed: « 2 → 4 parts ».
      expect(card(value)).toMatchObject({
        before: { kind: 'recipe', title: 'Curry de poulet', servings: 2 },
        after: { kind: 'recipe', title: 'Curry de poulet', servings: 4 },
      });
      expect(db.meals.slot(TODAY, 'dinner')?.recipe?.servings).toBe(4);
      expect(db.meals.slot(TOMORROW, 'lunch')).toBeDefined();
    });

    it('keeps the servings and the leftovers of the same recipe set again without servings', async () => {
      db.meals.put(TODAY, 'dinner', { recipeId: curry, servings: 4 });
      db.meals.put(TOMORROW, 'lunch', { leftoversOf: db.meals.slot(TODAY, 'dinner')?.id ?? '' });
      await ok({ action: 'set', date: TODAY, meal: 'dinner', recipeId: curry });
      expect(db.meals.slot(TODAY, 'dinner')).toMatchObject({
        recipe: { servings: 4 },
        leftoverServings: 2,
      });
      expect(db.meals.slot(TOMORROW, 'lunch')).toBeDefined();
    });

    it('refuses to replace a meal whose leftovers are planned later: nothing changes', async () => {
      db.meals.put(TODAY, 'dinner', { recipeId: curry });
      db.meals.put(TOMORROW, 'lunch', { leftoversOf: db.meals.slot(TODAY, 'dinner')?.id ?? '' });
      const refusal = await refused({ action: 'set', date: TODAY, meal: 'dinner', text: 'Resto' });
      expect(refusal.error).toContain(MEAL_HAS_LEFTOVERS);
      expect(refusal.error).toContain(`${TOMORROW} lunch`);
      expect(db.meals.slot(TODAY, 'dinner')?.recipe?.id).toBe(curry);
    });

    it('refuses an unknown recipe, an origin of leftovers that is empty, and a day out of reach', async () => {
      expect(
        (await refused({ action: 'set', date: TODAY, meal: 'lunch', recipeId: MISSING_ID })).error,
      ).toBe(MEAL_RECIPE_UNKNOWN);
      expect(
        (
          await refused({
            action: 'set',
            date: TODAY,
            meal: 'dinner',
            leftoversOf: { date: TODAY, meal: 'lunch' },
          })
        ).error,
      ).toBe(MEAL_ORIGIN_EMPTY);
      expect(
        (await refused({ action: 'set', date: addDays(NEXT_MONDAY, 7), meal: 'lunch', text: 'x' }))
          .error,
      ).toBe(MEAL_OUT_OF_REACH);
    });

    it('takes exactly one content: a recipe, a text or leftovers', async () => {
      expect(
        (await run({ action: 'set', date: TODAY, meal: 'lunch', recipeId: curry, text: 'x' })) as {
          ok: boolean;
        },
      ).toMatchObject({ ok: false });
      expect(
        (await run({ action: 'set', date: TODAY, meal: 'lunch' })) as { ok: boolean },
      ).toMatchObject({ ok: false });
      // A meal without recipe has no servings.
      expect(
        (await run({ action: 'set', date: TODAY, meal: 'lunch', text: 'x', servings: 2 })) as {
          ok: boolean;
        },
      ).toMatchObject({ ok: false });
      expect(db.meals.slot(TODAY, 'lunch')).toBeUndefined();
    });
  });

  describe('in one reply', () => {
    it(`changes ${String(MAX_MEAL_CHANGES_PER_REPLY)} slots directly at most, then points to meals_plan`, async () => {
      const reply = toSdkTools([tool], context())[MEALS_TOOL_NAME];
      const change = (args: unknown) =>
        reply?.execute?.(args, NO_OPTIONS) as Promise<{ ok: boolean; error?: string }>;
      db.meals.put(TODAY, 'dinner', { text: 'Resto' });
      expect((await change({ action: 'clear', date: TODAY, meal: 'dinner' })).ok).toBe(true);
      for (const day of [TOMORROW, addDays(TOMORROW, 1)]) {
        expect((await change({ action: 'set', date: day, meal: 'lunch', text: 'Soupe' })).ok).toBe(
          true,
        );
      }
      expect(await change({ action: 'set', date: TODAY, meal: 'lunch', text: 'Soupe' })).toEqual({
        ok: false,
        error: MEAL_TOO_MANY_CHANGES,
      });
      expect(db.meals.slot(TODAY, 'lunch')).toBeUndefined();
      // Reading stays open, and the next reply changes slots again.
      expect((await change({ action: 'read' })).ok).toBe(true);
      expect(
        (await run({ action: 'set', date: TODAY, meal: 'lunch', text: 'Soupe' })) as {
          ok: boolean;
        },
      ).toMatchObject({ ok: true });
    });
  });

  describe('clear', () => {
    it('empties a slot, the card showing what stood there', async () => {
      db.meals.put(TOMORROW, 'dinner', { text: 'Resto' });
      expect(labels({ action: 'clear', date: TOMORROW, meal: 'dinner' })).toEqual({
        running: 'vide jeudi soir',
        done: 'a vidé jeudi soir',
        failed: "n'a pas pu vider jeudi soir",
        unchanged: "n'a rien changé, jeudi soir était déjà vide",
      });
      const value = await ok({ action: 'clear', date: TOMORROW, meal: 'dinner' });
      expect(card(value)).toEqual({
        action: 'changed',
        date: TOMORROW,
        meal: 'dinner',
        before: { kind: 'text', title: 'Resto' },
        after: null,
      });
      expect(db.meals.slot(TOMORROW, 'dinner')).toBeUndefined();
    });

    it('refuses a meal whose leftovers are planned later, for Murphy to tell the owner', async () => {
      db.meals.put(TODAY, 'dinner', { recipeId: curry });
      db.meals.put(TOMORROW, 'lunch', { leftoversOf: db.meals.slot(TODAY, 'dinner')?.id ?? '' });
      expect((await refused({ action: 'clear', date: TODAY, meal: 'dinner' })).error).toContain(
        MEAL_HAS_LEFTOVERS,
      );
      expect(db.meals.slot(TODAY, 'dinner')).toBeDefined();
    });

    it('changes nothing on an empty slot, without failing the bubble', async () => {
      expect(await refused({ action: 'clear', date: TODAY, meal: 'lunch' })).toEqual({
        ok: false,
        error: MEAL_SLOT_EMPTY,
        unchanged: true,
      });
      expect(labels({ action: 'clear', date: TODAY, meal: 'lunch' })?.unchanged).toBe(
        "n'a rien changé, mercredi midi était déjà vide",
      );
    });
  });

  describe('shopping', () => {
    it('adds up the ingredients of the week from today, and marks « Faire les courses »', async () => {
      db.meals.put(MONDAY, 'dinner', { recipeId: soup });
      db.meals.put(TODAY, 'dinner', { recipeId: curry, servings: 4 });
      const value = await ok({ action: 'shopping' });
      expect(card(value)).toEqual({
        action: 'shopping',
        start: MONDAY,
        from: TODAY,
        meals: 1,
        needs: 3,
      });
      expect(value['items']).toEqual([
        expect.objectContaining({ quantity: 600, unit: 'g', untrustedName: 'blancs de poulet' }),
        expect.objectContaining({ quantity: 40, unit: 'cl', untrustedName: 'lait de coco' }),
        expect.objectContaining({ quantity: null, untrustedName: 'sel', staple: true }),
      ]);
      expect(labels({ action: 'shopping' })?.done).toBe('a fait le compte des courses');
    });

    it('tells the model what the stock covers of each need (#618)', async () => {
      db.meals.put(TODAY, 'dinner', { recipeId: curry, servings: 4 });
      db.pantry.add({
        name: 'Lait de coco',
        quantity: 20,
        unit: 'cl',
        place: 'pantry',
        expiresOn: null,
      });
      db.pantry.add({
        name: 'Blancs de poulet',
        quantity: null,
        unit: null,
        place: 'fridge',
        expiresOn: null,
      });
      const value = await ok({ action: 'shopping' });
      expect(value['items']).toEqual([
        expect.objectContaining({
          untrustedName: 'blancs de poulet',
          stock: { covered: true, have: { quantity: null, unit: null } },
        }),
        expect.objectContaining({
          untrustedName: 'lait de coco',
          stock: {
            covered: false,
            have: { quantity: 20, unit: 'cl' },
            toBuy: { quantity: 20, unit: 'cl' },
          },
        }),
        expect.objectContaining({ untrustedName: 'sel', stock: null }),
      ]);
    });

    it('reads the next week from its Monday', async () => {
      db.meals.put(NEXT_MONDAY, 'dinner', { recipeId: soup });
      const value = await ok({ action: 'shopping', start: NEXT_MONDAY });
      expect(card(value)).toMatchObject({ start: NEXT_MONDAY, from: NEXT_MONDAY, meals: 1 });
    });
  });
});
