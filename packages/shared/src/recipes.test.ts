import { describe, expect, it } from 'vitest';
import {
  MAX_RECIPE_INGREDIENTS,
  MAX_RECIPE_NOTE_LENGTH,
  MAX_RECIPE_STEPS,
  MAX_RECIPES,
  RECIPE_CATEGORIES,
  RECIPE_CATEGORY_LABELS,
  recipeContentSchema,
  recipeCountResponseSchema,
  recipeListQuerySchema,
  recipeListResponseSchema,
  recipeMarksSchema,
  recipeNoteSchema,
  recipeSchema,
  recipeSourceSchema,
  recipeUpdateRequestSchema,
} from './recipes';

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2026-12-29T10:00:00.000Z';

const content = {
  title: 'Curry de lentilles',
  servings: 4,
  prepMinutes: 15,
  cookMinutes: 25,
  category: 'main',
  ingredients: [
    { quantity: 200, unit: 'g', name: 'lentilles corail', detail: null },
    { quantity: null, unit: null, name: 'sel', detail: 'selon ton goût' },
  ],
  steps: [
    { text: 'Rincer les lentilles.', durationSeconds: null },
    { text: 'Cuire 20 min.', durationSeconds: 1200 },
  ],
};

const recipe = {
  id: ID,
  ...content,
  source: { kind: 'manual' },
  hasPhoto: false,
  rating: null,
  again: false,
  note: null,
  createdAt: DATE,
  updatedAt: DATE,
  cookedAt: null,
};

describe('the ceilings', () => {
  it('are those of the design', () => {
    expect(MAX_RECIPES).toBe(500);
    expect(MAX_RECIPE_INGREDIENTS).toBe(60);
    expect(MAX_RECIPE_STEPS).toBe(40);
    expect(MAX_RECIPE_NOTE_LENGTH).toBe(2000);
  });
});

describe('RECIPE_CATEGORY_LABELS', () => {
  it('names every category in French', () => {
    expect(RECIPE_CATEGORIES.map((category) => RECIPE_CATEGORY_LABELS[category])).toEqual([
      'Entrée',
      'Plat',
      'Dessert',
      'Petit-déjeuner',
      'Boisson',
      'Autre',
    ]);
  });
});

describe('recipeContentSchema', () => {
  it('takes a recipe written in the form', () => {
    expect(recipeContentSchema.parse(content)).toEqual(content);
  });

  it('cleans the texts', () => {
    const parsed = recipeContentSchema.parse({
      ...content,
      title: '  Curry\nde   lentilles\u200B ',
      ingredients: [{ quantity: 1, unit: ' c. à s. ', name: ' huile\u0007 ', detail: '  bio ' }],
      steps: [{ text: 'Rincer\r\nles lentilles.', durationSeconds: null }],
    });
    expect(parsed.title).toBe('Curry de lentilles');
    expect(parsed.ingredients).toEqual([
      { quantity: 1, unit: 'c. à s.', name: 'huile', detail: 'bio' },
    ]);
    expect(parsed.steps[0]?.text).toBe('Rincer les lentilles.');
  });

  it('takes an empty unit or detail as none', () => {
    const parsed = recipeContentSchema.parse({
      ...content,
      ingredients: [{ quantity: 3, unit: ' ', name: 'œufs', detail: '' }],
    });
    expect(parsed.ingredients).toEqual([{ quantity: 3, unit: null, name: 'œufs', detail: null }]);
  });

  it.each([
    ['an empty title', { title: ' ' }],
    ['a title of 121 characters', { title: 'x'.repeat(121) }],
    ['0 servings', { servings: 0 }],
    ['51 servings', { servings: 51 }],
    ['1.5 servings', { servings: 1.5 }],
    ['negative minutes', { prepMinutes: -1 }],
    ['minutes beyond a week', { cookMinutes: 7 * 24 * 60 + 1 }],
    ['an unknown category', { category: 'soup' }],
    ['no step', { steps: [] }],
    ['no ingredient', { ingredients: [] }],
    [
      'too many ingredients',
      { ingredients: Array.from({ length: 61 }, () => content.ingredients[0]) },
    ],
    ['too many steps', { steps: Array.from({ length: 41 }, () => content.steps[0]) }],
    [
      'an ingredient without a name',
      { ingredients: [{ quantity: 1, unit: null, name: '', detail: null }] },
    ],
    ['a quantity of 0', { ingredients: [{ quantity: 0, unit: null, name: 'œufs', detail: null }] }],
    [
      'an infinite quantity',
      { ingredients: [{ quantity: Infinity, unit: null, name: 'œufs', detail: null }] },
    ],
    ['an empty step', { steps: [{ text: ' ', durationSeconds: null }] }],
    ['a duration of 0', { steps: [{ text: 'Cuire', durationSeconds: 0 }] }],
    ['a duration beyond a day', { steps: [{ text: 'Cuire', durationSeconds: 86_401 }] }],
  ])('refuses %s', (_label, change) => {
    expect(recipeContentSchema.safeParse({ ...content, ...change }).success).toBe(false);
  });

  it('takes unknown minutes as null', () => {
    expect(
      recipeContentSchema.parse({ ...content, prepMinutes: null, cookMinutes: 0 }),
    ).toMatchObject({ prepMinutes: null, cookMinutes: 0 });
  });
});

describe('recipeSourceSchema', () => {
  it('takes a link with its address and its site', () => {
    const source = { kind: 'link', url: 'https://cuisine.example/curry', site: 'cuisine.example' };
    expect(recipeSourceSchema.parse(source)).toEqual(source);
  });

  it.each(['murphy', 'photo', 'manual'])('takes %s alone', (kind) => {
    expect(recipeSourceSchema.parse({ kind })).toEqual({ kind });
  });

  it.each([
    ['a link without address', { kind: 'link', site: 'cuisine.example' }],
    ['a link that is not on the web', { kind: 'link', url: 'file:///etc', site: 'x' }],
    ['an unknown kind', { kind: 'book' }],
  ])('refuses %s', (_label, source) => {
    expect(recipeSourceSchema.safeParse(source).success).toBe(false);
  });
});

describe('recipeNoteSchema', () => {
  it('keeps the line breaks, cleans each line and the blank lines beyond one', () => {
    expect(recipeNoteSchema.parse('  Moins de sel\u200B.\r\n\n\n\nDoubler  le curry. ')).toBe(
      'Moins de sel.\n\nDoubler le curry.',
    );
  });

  it('takes an empty note as none', () => {
    expect(recipeNoteSchema.parse(' \n ')).toBeNull();
    expect(recipeNoteSchema.parse(null)).toBeNull();
  });

  it('refuses a note beyond 2000 characters', () => {
    expect(recipeNoteSchema.safeParse('x'.repeat(2001)).success).toBe(false);
    expect(recipeNoteSchema.safeParse('x'.repeat(2000)).success).toBe(true);
  });
});

describe('recipeSchema', () => {
  it('takes a recipe as the routes answer it', () => {
    expect(recipeSchema.parse(recipe)).toEqual(recipe);
  });

  it.each([
    ['a rating of 0', { rating: 0 }],
    ['a rating of 6', { rating: 6 }],
    ['a date with an offset', { cookedAt: '2026-12-29T10:00:00+01:00' }],
  ])('refuses %s', (_label, change) => {
    expect(recipeSchema.safeParse({ ...recipe, ...change }).success).toBe(false);
  });
});

describe('recipeMarksSchema', () => {
  it('takes one change or several', () => {
    expect(recipeMarksSchema.parse({ rating: 5 })).toEqual({ rating: 5 });
    expect(recipeMarksSchema.parse({ again: true, note: 'Top' })).toEqual({
      again: true,
      note: 'Top',
    });
    expect(recipeMarksSchema.parse({ rating: null, note: null })).toEqual({
      rating: null,
      note: null,
    });
  });

  it('refuses no change at all', () => {
    expect(recipeMarksSchema.safeParse({}).success).toBe(false);
  });
});

describe('recipeUpdateRequestSchema', () => {
  it('takes the whole recipe', () => {
    expect(recipeUpdateRequestSchema.parse(content)).toEqual({ kind: 'content', content });
  });

  it('takes only marks', () => {
    expect(recipeUpdateRequestSchema.parse({ rating: 4 })).toEqual({
      kind: 'marks',
      marks: { rating: 4 },
    });
  });

  it('refuses a body that is neither', () => {
    expect(recipeUpdateRequestSchema.safeParse({ title: 'Curry' }).success).toBe(false);
    expect(recipeUpdateRequestSchema.safeParse({}).success).toBe(false);
    expect(recipeUpdateRequestSchema.safeParse(null).success).toBe(false);
  });

  it('tells the field refused, whole recipe or marks', () => {
    const whole = recipeUpdateRequestSchema.safeParse({ ...content, servings: 0 });
    expect(whole.error?.issues[0]?.path).toEqual(['servings']);
    const marks = recipeUpdateRequestSchema.safeParse({ rating: 6 });
    expect(marks.error?.issues[0]?.path).toEqual(['rating']);
  });

  it('reads a body with one key of the content as a whole recipe', () => {
    const partial = recipeUpdateRequestSchema.safeParse({ title: 'Dal', rating: 4 });
    expect(partial.error?.issues[0]?.path).toEqual(['servings']);
  });

  it('refuses a whole recipe with marks mixed in', () => {
    expect(recipeUpdateRequestSchema.safeParse({ ...content, rating: 4 }).success).toBe(false);
  });
});

describe('recipeListQuerySchema', () => {
  it('reads every filter of the query string', () => {
    expect(
      recipeListQuerySchema.parse({
        query: '  Curry ',
        category: 'main',
        favorites: 'true',
        again: 'false',
        maxMinutes: '30',
      }),
    ).toEqual({ query: 'Curry', category: 'main', favorites: true, again: false, maxMinutes: 30 });
  });

  it('takes no filter', () => {
    expect(recipeListQuerySchema.parse({})).toEqual({});
  });

  it('takes an empty search as none', () => {
    expect(recipeListQuerySchema.parse({ query: ' ' })).toEqual({});
  });

  it.each([
    { favorites: 'yes' },
    { maxMinutes: '0' },
    { maxMinutes: '3.5' },
    { maxMinutes: 'abc' },
    { category: 'soup' },
    { query: 'x'.repeat(121) },
  ])('refuses %j', (query) => {
    expect(recipeListQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe('the answers of the listing and the count', () => {
  it('take the summaries and the count', () => {
    const summary = {
      id: ID,
      title: 'Curry',
      prepMinutes: 15,
      cookMinutes: null,
      servings: 4,
      category: 'main',
      rating: 5,
      again: true,
      hasPhoto: true,
    };
    expect(recipeListResponseSchema.parse({ recipes: [summary] })).toEqual({
      recipes: [summary],
    });
    expect(recipeCountResponseSchema.parse({ count: 12 })).toEqual({ count: 12 });
  });
});
