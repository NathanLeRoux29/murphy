import { describe, expect, it } from 'vitest';
import {
  advancePrep,
  DEFAULT_MEAL_SETTINGS,
  leftoversInReach,
  mealSettingsSchema,
  mealSlotDeleteQuerySchema,
  mealSlotPutRequestSchema,
  mealSlotSchema,
  weekDays,
  weekStart,
} from './meals';
import type { RecipeIngredient, RecipeStep } from './recipes';

describe('weekStart', () => {
  it.each([
    // A Monday is its own start.
    ['2026-12-28', '2026-12-28'],
    ['2026-12-29', '2026-12-28'],
    ['2026-12-31', '2026-12-28'],
    // A Sunday ends the week begun six days before.
    ['2027-01-03', '2026-12-28'],
    // A new year in the middle of the week.
    ['2027-01-01', '2026-12-28'],
    ['2027-01-04', '2027-01-04'],
    // A leap day.
    ['2028-02-29', '2028-02-28'],
  ])('%s → %s', (day, start) => {
    expect(weekStart(day)).toBe(start);
  });
});

describe('weekDays', () => {
  it('gives the seven days from the Monday, across the new year', () => {
    expect(weekDays('2026-12-28')).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
  });
});

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const DATES = { createdAt: '2026-12-29T10:00:00.000Z', updatedAt: '2026-12-29T10:00:00.000Z' };

describe('leftoversInReach', () => {
  const dinner = { date: '2026-12-28', meal: 'dinner' } as const;

  it.each([
    // The lunch's leftovers for the dinner of the same day, never the reverse.
    [{ date: '2026-12-28', meal: 'lunch' } as const, '2026-12-28', 'dinner', true],
    [dinner, '2026-12-28', 'lunch', false],
    [dinner, '2026-12-28', 'dinner', false],
    // 1 to 3 days after, any meal.
    [dinner, '2026-12-29', 'lunch', true],
    [dinner, '2026-12-31', 'dinner', true],
    [dinner, '2027-01-01', 'lunch', false],
    [dinner, '2026-12-27', 'dinner', false],
  ] as const)('leftovers of %o on %s %s: %s', (origin, date, meal, expected) => {
    expect(leftoversInReach(origin, date, meal)).toBe(expected);
  });
});

describe('mealSlotSchema', () => {
  const base = { id: ID, date: '2026-12-29', meal: 'dinner', leftoverServings: 0, ...DATES };
  const recipe = { id: OTHER, title: 'Curry', totalMinutes: 35, hasPhoto: false, servings: 2 };
  const leftovers = {
    slotId: OTHER,
    date: '2026-12-28',
    meal: 'dinner',
    title: 'Curry',
    servings: 2,
  };

  it('takes exactly one content: a recipe, a text or leftovers', () => {
    expect(
      mealSlotSchema.safeParse({ ...base, recipe, text: null, leftoversOf: null }).success,
    ).toBe(true);
    expect(
      mealSlotSchema.safeParse({ ...base, recipe: null, text: 'Resto', leftoversOf: null }).success,
    ).toBe(true);
    expect(
      mealSlotSchema.safeParse({ ...base, recipe: null, text: null, leftoversOf: leftovers })
        .success,
    ).toBe(true);
    expect(
      mealSlotSchema.safeParse({ ...base, recipe, text: 'Resto', leftoversOf: null }).success,
    ).toBe(false);
    expect(
      mealSlotSchema.safeParse({ ...base, recipe: null, text: null, leftoversOf: null }).success,
    ).toBe(false);
  });

  it('keeps servings for the leftovers on a recipe alone', () => {
    expect(
      mealSlotSchema.safeParse({
        ...base,
        leftoverServings: 2,
        recipe: null,
        text: 'Pizza',
        leftoversOf: null,
      }).success,
    ).toBe(false);
  });
});

describe('mealSlotPutRequestSchema', () => {
  it.each([
    [{ recipeId: ID, servings: 4 }, true],
    [{ recipeId: ID }, true],
    [{ text: '  Resto  ' }, true],
    [{ leftoversOf: ID, servings: 2 }, true],
    [{ leftoversOf: ID }, true],
    [{ recipeId: ID, servings: 0 }, false],
    [{ recipeId: ID, servings: 51 }, false],
    [{ recipeId: ID, servings: 2.5 }, false],
    [{ text: '' }, false],
    [{ text: 'x'.repeat(121) }, false],
    [{ text: 'Resto', servings: 2 }, false],
    [{ recipeId: ID, text: 'Resto' }, false],
    [{ recipeId: 'curry' }, false],
    [{}, false],
  ])('%j → %s', (body, valid) => {
    expect(mealSlotPutRequestSchema.safeParse(body).success).toBe(valid);
  });

  it('cleans the text', () => {
    expect(mealSlotPutRequestSchema.parse({ text: '  Resto\u200b  du coin ' })).toEqual({
      text: 'Resto du coin',
    });
  });
});

describe('mealSlotDeleteQuerySchema', () => {
  it('reads whether the leftovers go with the slot', () => {
    expect(mealSlotDeleteQuerySchema.parse({ withLeftovers: 'true' })).toEqual({
      withLeftovers: true,
    });
    expect(mealSlotDeleteQuerySchema.parse({ withLeftovers: 'false' })).toEqual({
      withLeftovers: false,
    });
    expect(mealSlotDeleteQuerySchema.parse({})).toEqual({});
    expect(mealSlotDeleteQuerySchema.safeParse({ withLeftovers: 'oui' }).success).toBe(false);
  });
});

describe('mealSettingsSchema', () => {
  it('takes the settings by default', () => {
    expect(mealSettingsSchema.parse(DEFAULT_MEAL_SETTINGS)).toEqual({
      prepareWeek: { enabled: false, day: 7, time: '10:00' },
      beforeCooking: { enabled: false, time: '18:30' },
      defaultServings: 2,
    });
  });

  it.each([
    [{ prepareWeek: { enabled: true, day: 0, time: '10:00' } }],
    [{ prepareWeek: { enabled: true, day: 8, time: '10:00' } }],
    [{ beforeCooking: { enabled: true, time: '25:00' } }],
    [{ defaultServings: 0 }],
    [{ defaultServings: 51 }],
  ])('refuses %j', (change) => {
    expect(mealSettingsSchema.safeParse({ ...DEFAULT_MEAL_SETTINGS, ...change }).success).toBe(
      false,
    );
  });
});

function ingredient(name: string, detail: string | null = null): RecipeIngredient {
  return { quantity: 1, unit: null, name, detail };
}

function step(text: string): RecipeStep {
  return { text, durationSeconds: null };
}

describe('advancePrep', () => {
  it('finds what is prepared ahead in the steps, the ingredients and the note', () => {
    expect(
      advancePrep({
        ingredients: [
          ingredient('pois chiches secs', 'trempés la veille'),
          ingredient('romarin'),
          ingredient('crevettes surgelées'),
        ],
        steps: [
          step('Décongeler les crevettes au réfrigérateur.'),
          step('Faire mariner le poulet avec le romarin.'),
          step('Cuire 20 min.'),
          step('Laisser reposer une nuit au frais.'),
          step('Faire tremper les haricots toute la nuit.'),
        ],
        note: 'Meilleur préparé la veille.',
      }),
    ).toEqual([
      'pois chiches secs : trempés la veille',
      'Décongeler les crevettes au réfrigérateur.',
      'Faire mariner le poulet avec le romarin.',
      'Laisser reposer une nuit au frais.',
      'Faire tremper les haricots toute la nuit.',
      'Meilleur préparé la veille.',
    ]);
  });

  it('invents nothing: a recipe without a word of it gives none', () => {
    expect(
      advancePrep({
        // « romarin » and « marine » inside other words are no marinade.
        ingredients: [ingredient('romarin'), ingredient('sauce marinière')],
        steps: [step('Cuire les pâtes 10 min.'), step('Servir avec le romarin.')],
        note: null,
      }),
    ).toEqual([]);
  });

  it.each([
    // Each word bounded on the right: none of these is something to prepare ahead.
    ['Servir avec une trempette.'],
    ['Une bonne trempe.'],
    ['Un marin pêcheur.'],
    ['Saupoudrer de romarin.'],
    ['Congeler le reste.'],
    ['Allumer la veilleuse.'],
    ['Une nuitée au gîte.'],
  ])('finds nothing in « %s »', (text) => {
    expect(advancePrep({ ingredients: [], steps: [step(text)], note: null })).toEqual([]);
  });

  it.each([
    ['Tremper les pois chiches.'],
    ['Trempez les haricots.'],
    ['Lentilles trempées.'],
    ['Mariner le poulet.'],
    ['Marinez 2 h.'],
    ['Préparer la marinade.'],
    ['Poulet mariné.'],
    ['Cuisses marinées.'],
    ['Décongeler les crevettes.'],
  ])('finds « %s »', (text) => {
    expect(advancePrep({ ingredients: [], steps: [step(text)], note: null })).toEqual([text]);
  });

  it('shortens a long step', () => {
    const [line] = advancePrep({
      ingredients: [ingredient('poulet')],
      steps: [step(`Faire mariner le poulet ${'longtemps '.repeat(40)}`)],
      note: null,
    });
    expect(Array.from(line ?? '').length).toBeLessThanOrEqual(160);
    expect(line?.endsWith('…')).toBe(true);
  });
});
