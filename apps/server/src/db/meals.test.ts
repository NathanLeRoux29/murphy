import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import {
  DEFAULT_MEAL_SETTINGS,
  mealSlotSchema,
  type MealSlot,
  type RecipeContent,
} from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { createDb, type Db } from './client';
import { MealError, type MealRefusal } from './meals';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

/** The meal error `fn` throws; any other error is thrown again. */
function refusal(fn: () => unknown): MealRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof MealError) return error.reason;
    throw error;
  }
  throw new Error('Not refused.');
}

function content(overrides: Partial<RecipeContent> = {}): RecipeContent {
  return {
    title: 'Curry de poulet',
    servings: 2,
    prepMinutes: 15,
    cookMinutes: 20,
    category: 'main',
    ingredients: [{ quantity: 300, unit: 'g', name: 'poulet', detail: null }],
    steps: [{ text: 'Cuire.', durationSeconds: null }],
    ...overrides,
  };
}

const MANUAL = { kind: 'manual' } as const;

describe('MealStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', {
      migrationsFolder,
      now: () => (clock += 10),
      newId: makeIds(),
    });
  });
  afterEach(() => {
    db.close();
  });

  function slotOf(date: string, meal: 'lunch' | 'dinner'): MealSlot {
    const slot = db.meals.slot(date, meal);
    if (slot === undefined) throw new Error(`No slot on ${date} ${meal}.`);
    return slot;
  }

  describe('slots written and read', () => {
    it('puts a recipe, a text and leftovers, and reads the week in order', () => {
      const curry = db.recipes.create(content(), MANUAL);
      const dinner = db.meals.put('2026-12-29', 'dinner', { recipeId: curry.id, servings: 2 });
      db.meals.put('2026-12-29', 'lunch', { text: ' Cantine ' });
      db.meals.put('2026-12-30', 'lunch', { leftoversOf: dinner.id, servings: 2 });
      // Outside the week: not read.
      db.meals.put('2027-01-04', 'lunch', { text: 'Resto' });

      const week = db.meals.week('2026-12-28');
      expect(week.start).toBe('2026-12-28');
      expect(week.slots.map((slot) => mealSlotSchema.parse(slot))).toHaveLength(3);
      expect(week.slots.map(({ date, meal }) => [date, meal])).toEqual([
        ['2026-12-29', 'lunch'],
        ['2026-12-29', 'dinner'],
        ['2026-12-30', 'lunch'],
      ]);
      expect(week.slots[0]).toMatchObject({ text: 'Cantine', recipe: null, leftoversOf: null });
      expect(week.slots[1]).toMatchObject({
        recipe: {
          id: curry.id,
          title: 'Curry de poulet',
          totalMinutes: 35,
          hasPhoto: false,
          servings: 2,
        },
        text: null,
        leftoversOf: null,
        leftoverServings: 2,
      });
      expect(week.slots[2]).toMatchObject({
        recipe: null,
        text: null,
        leftoversOf: {
          slotId: dinner.id,
          date: '2026-12-29',
          meal: 'dinner',
          title: 'Curry de poulet',
          servings: 2,
        },
      });
    });

    it('gives a recipe or leftovers the servings by default when none are given', () => {
      const curry = db.recipes.create(content(), MANUAL);
      db.meals.setSettings({ ...DEFAULT_MEAL_SETTINGS, defaultServings: 3 });
      const slot = db.meals.put('2026-12-29', 'dinner', { recipeId: curry.id });
      expect(slot.recipe?.servings).toBe(3);
      const leftovers = db.meals.put('2026-12-30', 'dinner', { leftoversOf: slot.id });
      expect(leftovers.leftoversOf?.servings).toBe(3);
      expect(slotOf('2026-12-29', 'dinner').leftoverServings).toBe(3);
    });

    it('reads a recipe without times as without a total', () => {
      const quick = db.recipes.create(content({ prepMinutes: null, cookMinutes: null }), MANUAL);
      expect(db.meals.put('2026-12-29', 'dinner', { recipeId: quick.id }).recipe).toMatchObject({
        totalMinutes: null,
      });
    });

    it('replaces a filled slot', () => {
      const curry = db.recipes.create(content(), MANUAL);
      db.meals.put('2026-12-29', 'dinner', { text: 'Resto' });
      const replaced = db.meals.put('2026-12-29', 'dinner', { recipeId: curry.id, servings: 4 });
      expect(replaced).toMatchObject({ text: null, recipe: { id: curry.id, servings: 4 } });
      expect(db.meals.week('2026-12-28').slots).toHaveLength(1);
    });

    it('refuses an unknown recipe, an invalid content or date, nothing written', () => {
      expect(refusal(() => db.meals.put('2026-12-29', 'dinner', { recipeId: UNKNOWN_ID }))).toBe(
        'recipe_not_found',
      );
      expect(refusal(() => db.meals.put('2026-12-29', 'dinner', { text: ' ' }))).toBe('invalid');
      expect(refusal(() => db.meals.put('2026-02-30', 'dinner', { text: 'Resto' }))).toBe(
        'invalid',
      );
      expect(refusal(() => db.meals.put('2026-12-29', 'brunch' as never, { text: 'Resto' }))).toBe(
        'invalid',
      );
      expect(db.meals.week('2026-12-28').slots).toEqual([]);
    });

    it('changes the servings of a recipe', () => {
      const curry = db.recipes.create(content(), MANUAL);
      db.meals.put('2026-12-29', 'dinner', { recipeId: curry.id, servings: 2 });
      expect(db.meals.setServings('2026-12-29', 'dinner', 5).recipe?.servings).toBe(5);
    });

    it('refuses servings on a text and on an empty slot', () => {
      db.meals.put('2026-12-29', 'dinner', { text: 'Resto' });
      expect(refusal(() => db.meals.setServings('2026-12-29', 'dinner', 2))).toBe('no_servings');
      expect(refusal(() => db.meals.setServings('2026-12-29', 'lunch', 2))).toBe('slot_not_found');
      expect(refusal(() => db.meals.setServings('2026-12-29', 'dinner', 0))).toBe('invalid');
    });

    it('empties a slot, and says when it was empty already', () => {
      db.meals.put('2026-12-29', 'dinner', { text: 'Resto' });
      expect(db.meals.clear('2026-12-29', 'dinner', false)).toBe(true);
      expect(db.meals.clear('2026-12-29', 'dinner', false)).toBe(false);
      expect(db.meals.slot('2026-12-29', 'dinner')).toBeUndefined();
    });
  });

  describe('leftovers', () => {
    function curryOn(date: string, meal: 'lunch' | 'dinner' = 'dinner', servings = 2): MealSlot {
      const curry = db.recipes.create(content(), MANUAL);
      return db.meals.put(date, meal, { recipeId: curry.id, servings });
    }

    it('adds their servings to the meal they come from, and takes them back when removed', () => {
      const origin = curryOn('2026-12-29');
      db.meals.put('2026-12-30', 'lunch', { leftoversOf: origin.id, servings: 2 });
      db.meals.put('2026-12-31', 'lunch', { leftoversOf: origin.id, servings: 1 });
      expect(slotOf('2026-12-29', 'dinner').leftoverServings).toBe(3);
      db.meals.clear('2026-12-30', 'lunch', false);
      expect(slotOf('2026-12-29', 'dinner').leftoverServings).toBe(1);
    });

    it('moves the servings of the meal they come from with their own', () => {
      const origin = curryOn('2026-12-29');
      db.meals.put('2026-12-30', 'lunch', { leftoversOf: origin.id, servings: 2 });
      db.meals.setServings('2026-12-30', 'lunch', 4);
      expect(slotOf('2026-12-29', 'dinner').leftoverServings).toBe(4);
      expect(slotOf('2026-12-30', 'lunch').leftoversOf?.servings).toBe(4);
    });

    it('takes back their servings when replaced by something else', () => {
      const origin = curryOn('2026-12-29');
      db.meals.put('2026-12-30', 'lunch', { leftoversOf: origin.id, servings: 2 });
      db.meals.put('2026-12-30', 'lunch', { text: 'Cantine' });
      expect(slotOf('2026-12-29', 'dinner').leftoverServings).toBe(0);
    });

    it('refuses to empty or replace the meal they come from without its leftovers', () => {
      const origin = curryOn('2026-12-29');
      db.meals.put('2026-12-30', 'lunch', { leftoversOf: origin.id, servings: 2 });
      expect(refusal(() => db.meals.clear('2026-12-29', 'dinner', false))).toBe('has_leftovers');
      expect(refusal(() => db.meals.put('2026-12-29', 'dinner', { text: 'Resto' }))).toBe(
        'has_leftovers',
      );
      expect(db.meals.week('2026-12-28').slots).toHaveLength(2);
      // Asked with them: both go.
      db.meals.put('2026-12-29', 'dinner', { text: 'Resto' }, { withLeftovers: true });
      expect(db.meals.slot('2026-12-30', 'lunch')).toBeUndefined();
      const again = curryOn('2026-12-31');
      db.meals.put('2027-01-01', 'lunch', { leftoversOf: again.id, servings: 2 });
      expect(db.meals.clear('2026-12-31', 'dinner', true)).toBe(true);
      expect(db.meals.slot('2027-01-01', 'lunch')).toBeUndefined();
    });

    it('come from a meal of the 3 days before, or from the lunch of the same day', () => {
      const origin = curryOn('2026-12-29');
      const lunch = curryOn('2027-01-02', 'lunch');
      const leftovers = (date: string, meal: 'lunch' | 'dinner', of: MealSlot) =>
        refusal(() => db.meals.put(date, meal, { leftoversOf: of.id, servings: 1 }));
      expect(db.meals.put('2027-01-01', 'dinner', { leftoversOf: origin.id }).date).toBe(
        '2027-01-01',
      );
      expect(
        db.meals.put('2027-01-01', 'lunch', { leftoversOf: origin.id, servings: 1 }).date,
      ).toBe('2027-01-01');
      expect(db.meals.put('2027-01-02', 'dinner', { leftoversOf: lunch.id }).date).toBe(
        '2027-01-02',
      );
      expect(leftovers('2027-01-02', 'dinner', origin)).toBe('leftovers_too_far');
      expect(leftovers('2026-12-28', 'dinner', origin)).toBe('leftovers_too_far');
      expect(leftovers('2026-12-29', 'lunch', origin)).toBe('leftovers_too_far');
    });

    it('never come from leftovers, nor from an empty slot', () => {
      const origin = curryOn('2026-12-29');
      const first = db.meals.put('2026-12-30', 'lunch', { leftoversOf: origin.id, servings: 1 });
      expect(
        refusal(() => db.meals.put('2026-12-30', 'dinner', { leftoversOf: first.id, servings: 1 })),
      ).toBe('leftovers_of_leftovers');
      expect(refusal(() => db.meals.put('2026-12-30', 'dinner', { leftoversOf: UNKNOWN_ID }))).toBe(
        'slot_not_found',
      );
    });

    it('may come from a text, which counts no servings', () => {
      const pizza = db.meals.put('2026-12-29', 'dinner', { text: 'Pizza maison' });
      const leftovers = db.meals.put('2026-12-30', 'lunch', { leftoversOf: pizza.id, servings: 2 });
      expect(leftovers.leftoversOf).toMatchObject({ title: 'Pizza maison', servings: 2 });
      expect(slotOf('2026-12-29', 'dinner').leftoverServings).toBe(0);
    });

    it('refuses more servings for leftovers than a recipe takes', () => {
      const origin = curryOn('2026-12-29', 'dinner', 2);
      db.meals.put('2026-12-30', 'lunch', { leftoversOf: origin.id, servings: 40 });
      db.meals.put('2026-12-30', 'dinner', { leftoversOf: origin.id, servings: 10 });
      expect(
        refusal(() => db.meals.put('2026-12-31', 'lunch', { leftoversOf: origin.id, servings: 1 })),
      ).toBe('too_many_servings');
      expect(refusal(() => db.meals.setServings('2026-12-30', 'lunch', 41))).toBe(
        'too_many_servings',
      );
      expect(slotOf('2026-12-29', 'dinner').leftoverServings).toBe(50);
    });
  });

  describe('a recipe removed from the notebook', () => {
    it('leaves its title as the text of its slots, their leftovers kept', () => {
      const curry = db.recipes.create(content(), MANUAL);
      const origin = db.meals.put('2026-12-29', 'dinner', { recipeId: curry.id, servings: 2 });
      db.meals.put('2026-12-30', 'lunch', { leftoversOf: origin.id, servings: 2 });
      db.meals.put('2027-01-02', 'dinner', { recipeId: curry.id, servings: 4 });

      expect(db.recipes.remove(curry.id)).toEqual({ photo: null });
      expect(slotOf('2026-12-29', 'dinner')).toMatchObject({
        id: origin.id,
        recipe: null,
        text: 'Curry de poulet',
        leftoverServings: 0,
      });
      expect(slotOf('2027-01-02', 'dinner')).toMatchObject({ text: 'Curry de poulet' });
      expect(slotOf('2026-12-30', 'lunch').leftoversOf).toMatchObject({
        slotId: origin.id,
        title: 'Curry de poulet',
      });
      // Its leftovers removed after: nothing to take back from a text.
      expect(db.meals.clear('2026-12-30', 'lunch', false)).toBe(true);
    });
  });

  describe('the history', () => {
    it('erases the slots before a day, the others kept', () => {
      db.meals.put('2025-11-24', 'dinner', { text: 'Vieux' });
      db.meals.put('2025-11-25', 'dinner', { text: 'Limite' });
      expect(db.meals.purge('2025-11-25')).toBe(1);
      expect(db.meals.slot('2025-11-24', 'dinner')).toBeUndefined();
      expect(db.meals.slot('2025-11-25', 'dinner')).toMatchObject({ text: 'Limite' });
    });
  });

  describe('the settings', () => {
    it('reads the settings by default, then those written', () => {
      expect(db.meals.settings()).toEqual(DEFAULT_MEAL_SETTINGS);
      const changed = {
        prepareWeek: { enabled: true, day: 5, time: '19:00' },
        beforeCooking: { enabled: true, time: '17:45' },
        defaultServings: 4,
      };
      expect(db.meals.setSettings(changed)).toEqual(changed);
      expect(db.meals.settings()).toEqual(changed);
    });

    it('refuses invalid settings', () => {
      expect(
        refusal(() => db.meals.setSettings({ ...DEFAULT_MEAL_SETTINGS, defaultServings: 0 })),
      ).toBe('invalid');
    });
  });
});

describe('the base of the meals', () => {
  function fileDb(): Database.Database {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-meals-'));
    const file = path.join(dir, 'base.sqlite');
    const db = createDb(file, { migrationsFolder });
    const raw = new Database(file);
    raw.pragma('foreign_keys = ON');
    onTestFinished(() => {
      raw.close();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    return raw;
  }

  const insert =
    'INSERT INTO meal_slots (id, date, meal, recipe_id, text, leftovers_of, servings, leftover_servings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)';

  it('holds one content per slot, one slot per meal, and the servings, in the base itself', () => {
    const raw = fileDb();
    raw.prepare(insert).run('s1', '2026-12-29', 'dinner', null, 'Resto', null, null, 0);
    // Two contents, none, a meal unknown, a second slot on the same meal.
    expect(() =>
      raw.prepare(insert).run('s2', '2026-12-30', 'dinner', null, 'Resto', 's1', null, 0),
    ).toThrow(/CHECK/);
    expect(() =>
      raw.prepare(insert).run('s2', '2026-12-30', 'dinner', null, null, null, 2, 0),
    ).toThrow(/CHECK/);
    expect(() =>
      raw.prepare(insert).run('s2', '2026-12-30', 'brunch', null, 'Resto', null, null, 0),
    ).toThrow(/CHECK/);
    expect(() =>
      raw.prepare(insert).run('s2', '2026-12-29', 'dinner', null, 'Resto', null, null, 0),
    ).toThrow(/UNIQUE/);
    // Servings on a text, none on leftovers, servings for leftovers on a text.
    expect(() =>
      raw.prepare(insert).run('s2', '2026-12-30', 'dinner', null, 'Resto', null, 2, 0),
    ).toThrow(/CHECK/);
    expect(() =>
      raw.prepare(insert).run('s2', '2026-12-30', 'dinner', null, null, 's1', null, 0),
    ).toThrow(/CHECK/);
    expect(() =>
      raw.prepare(insert).run('s2', '2026-12-30', 'dinner', null, 'Resto', null, null, 2),
    ).toThrow(/CHECK/);
    // A recipe unknown.
    expect(() =>
      raw.prepare(insert).run('s2', '2026-12-30', 'dinner', 'r1', null, null, 2, 0),
    ).toThrow(/FOREIGN KEY/);
  });

  it('removes the leftovers with the slot they come from', () => {
    const raw = fileDb();
    raw.prepare(insert).run('s1', '2026-12-29', 'dinner', null, 'Pizza', null, null, 0);
    raw.prepare(insert).run('s2', '2026-12-30', 'lunch', null, null, 's1', 2, 0);
    raw.prepare("DELETE FROM meal_slots WHERE id = 's1'").run();
    expect(raw.prepare('SELECT id FROM meal_slots').all()).toEqual([]);
  });

  it('holds one row of settings at most', () => {
    const raw = fileDb();
    const settings = "INSERT INTO meal_settings VALUES (?, 0, 7, '10:00', 0, '18:30', 2)";
    raw.prepare(settings).run(1);
    expect(() => raw.prepare(settings).run(2)).toThrow(/CHECK/);
  });
});
