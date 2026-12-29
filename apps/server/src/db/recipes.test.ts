import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { MAX_RECIPES, type RecipeContent } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { createDb, type Db } from './client';
import { RecipeError, type RecipeRefusal } from './recipes';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

/** The recipe error `fn` throws; any other error is thrown again. */
function refusal(fn: () => unknown): RecipeRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof RecipeError) return error.reason;
    throw error;
  }
  throw new Error('Not refused.');
}

function content(overrides: Partial<RecipeContent> = {}): RecipeContent {
  return {
    title: 'Curry de lentilles',
    servings: 4,
    prepMinutes: 15,
    cookMinutes: 25,
    category: 'main',
    ingredients: [
      { quantity: 200, unit: 'g', name: 'lentilles corail', detail: null },
      { quantity: 40, unit: 'cl', name: 'lait de coco', detail: null },
      { quantity: null, unit: null, name: 'sel', detail: 'selon ton goût' },
    ],
    steps: [
      { text: 'Rincer les lentilles.', durationSeconds: null },
      { text: 'Cuire 20 min.', durationSeconds: 1200 },
    ],
    ...overrides,
  };
}

const MANUAL = { kind: 'manual' } as const;

/** A base in a file of its own, and a raw connection to it; both closed after the test. */
function fileDb(): { db: Db; raw: Database.Database; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-recipes-'));
  const file = path.join(dir, 'base.sqlite');
  const db = createDb(file, { migrationsFolder });
  const raw = new Database(file);
  onTestFinished(() => {
    raw.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, raw, file };
}

describe('RecipeStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', {
      migrationsFolder,
      // Every write moves the clock: the writes never share a date.
      now: () => (clock += 10),
      newId: makeIds(),
    });
  });
  afterEach(() => {
    db.close();
  });

  describe('create and get', () => {
    it('creates a recipe and reads it back whole, in order', () => {
      const recipe = db.recipes.create(content(), MANUAL);
      expect(recipe).toEqual({
        id: '00000000-0000-4000-8000-000000000001',
        ...content(),
        source: { kind: 'manual' },
        hasPhoto: false,
        rating: null,
        again: false,
        note: null,
        createdAt: new Date(1_010).toISOString(),
        updatedAt: new Date(1_010).toISOString(),
        cookedAt: null,
      });
      expect(db.recipes.get(recipe.id)).toEqual(recipe);
    });

    it('keeps the address and the site of a link', () => {
      const source = {
        kind: 'link',
        url: 'https://cuisine.example/curry',
        site: 'cuisine.example',
      };
      const recipe = db.recipes.create(content(), source as never);
      expect(db.recipes.get(recipe.id)?.source).toEqual(source);
    });

    it('cleans the texts with the shared schema', () => {
      const recipe = db.recipes.create(content({ title: '  Curry\u200B  doux ' }), MANUAL);
      expect(recipe.title).toBe('Curry doux');
    });

    it('refuses a recipe the shared schema refuses, nothing written', () => {
      expect(refusal(() => db.recipes.create(content({ title: ' ' }), MANUAL))).toBe('invalid');
      expect(refusal(() => db.recipes.create(content({ servings: 0 }), MANUAL))).toBe('invalid');
      expect(refusal(() => db.recipes.create(content(), { kind: 'book' } as never))).toBe(
        'invalid',
      );
      expect(db.recipes.count()).toBe(0);
    });

    it('gives nothing for an unknown recipe', () => {
      expect(db.recipes.get('00000000-0000-4000-8000-000000000099')).toBeUndefined();
    });
  });

  describe('the ceiling', () => {
    it(`refuses a recipe beyond ${String(MAX_RECIPES)}`, () => {
      for (let index = 0; index < MAX_RECIPES; index++) {
        db.recipes.create(content({ title: `Recette ${String(index)}` }), MANUAL);
      }
      expect(db.recipes.count()).toBe(MAX_RECIPES);
      expect(refusal(() => db.recipes.create(content(), MANUAL))).toBe('recipes_full');
      expect(db.recipes.count()).toBe(MAX_RECIPES);
    });
  });

  describe('update', () => {
    it('rewrites the recipe, its ingredients and its steps, its marks and source kept', () => {
      const recipe = db.recipes.create(content(), MANUAL);
      db.recipes.mark(recipe.id, { rating: 5, again: true, note: 'Top' });
      const changed = content({
        title: 'Curry de pois chiches',
        servings: 2,
        prepMinutes: null,
        category: 'starter',
        ingredients: [{ quantity: 1, unit: 'boîte', name: 'pois chiches', detail: null }],
        steps: [{ text: 'Égoutter.', durationSeconds: null }],
      });
      const updated = db.recipes.update(recipe.id, changed);
      expect(updated).toMatchObject({
        ...changed,
        rating: 5,
        again: true,
        note: 'Top',
        source: { kind: 'manual' },
        createdAt: recipe.createdAt,
      });
      expect(updated.updatedAt > recipe.updatedAt).toBe(true);
      expect(db.recipes.get(recipe.id)).toEqual(updated);
    });

    it('rewrites nothing when the new content is refused', () => {
      const recipe = db.recipes.create(content(), MANUAL);
      expect(refusal(() => db.recipes.update(recipe.id, content({ steps: [] })))).toBe('invalid');
      expect(db.recipes.get(recipe.id)).toEqual(recipe);
    });

    it('rolls the whole rewrite back when a write fails midway', () => {
      const { db: fileBase, raw } = fileDb();
      const recipe = fileBase.recipes.create(content(), MANUAL);
      // A trigger refuses the steps: the ingredients, already rewritten, come back.
      raw.exec(
        "CREATE TRIGGER refuse_steps BEFORE INSERT ON recipe_steps BEGIN SELECT RAISE(ABORT, 'no'); END;",
      );
      expect(() =>
        fileBase.recipes.update(
          recipe.id,
          content({ ingredients: [{ quantity: 1, unit: null, name: 'riz', detail: null }] }),
        ),
      ).toThrow();
      raw.exec('DROP TRIGGER refuse_steps;');
      expect(fileBase.recipes.get(recipe.id)).toEqual(recipe);
    });

    it('refuses an unknown recipe', () => {
      expect(
        refusal(() => db.recipes.update('00000000-0000-4000-8000-000000000099', content())),
      ).toBe('recipe_not_found');
    });
  });

  describe('mark', () => {
    it('changes the stars, « à refaire » and the note, each alone', () => {
      const recipe = db.recipes.create(content(), MANUAL);
      expect(db.recipes.mark(recipe.id, { rating: 4 })).toMatchObject({
        rating: 4,
        again: false,
        note: null,
      });
      expect(db.recipes.mark(recipe.id, { again: true })).toMatchObject({ rating: 4, again: true });
      expect(db.recipes.mark(recipe.id, { note: ' Moins de sel ' })).toMatchObject({
        rating: 4,
        again: true,
        note: 'Moins de sel',
      });
      expect(db.recipes.mark(recipe.id, { rating: null, note: '' })).toMatchObject({
        rating: null,
        again: true,
        note: null,
      });
    });

    it('refuses marks out of bounds, and an unknown recipe', () => {
      const recipe = db.recipes.create(content(), MANUAL);
      expect(refusal(() => db.recipes.mark(recipe.id, { rating: 6 }))).toBe('invalid');
      expect(refusal(() => db.recipes.mark(recipe.id, {}))).toBe('invalid');
      expect(
        refusal(() => db.recipes.mark('00000000-0000-4000-8000-000000000099', { again: true })),
      ).toBe('recipe_not_found');
    });
  });

  describe('cooked', () => {
    it('notes when the recipe was cooked, its other dates kept', () => {
      const recipe = db.recipes.create(content(), MANUAL);
      const cooked = db.recipes.cooked(recipe.id);
      expect(cooked.cookedAt).toBe(new Date(1_020).toISOString());
      expect(cooked.updatedAt).toBe(recipe.updatedAt);
    });

    it('refuses an unknown recipe', () => {
      expect(refusal(() => db.recipes.cooked('00000000-0000-4000-8000-000000000099'))).toBe(
        'recipe_not_found',
      );
    });
  });

  describe('remove', () => {
    it('removes the recipe, its ingredients and its steps, and gives its photo', () => {
      const { db: fileBase, raw } = fileDb();
      const recipe = fileBase.recipes.create(content(), MANUAL);
      fileBase.recipes.setPhoto(recipe.id, '00000000-0000-4000-8000-0000000000aa.jpg');
      expect(fileBase.recipes.remove(recipe.id)).toEqual({
        photo: '00000000-0000-4000-8000-0000000000aa.jpg',
      });
      expect(fileBase.recipes.get(recipe.id)).toBeUndefined();
      expect(raw.prepare('SELECT COUNT(*) AS n FROM recipe_ingredients').get()).toEqual({ n: 0 });
      expect(raw.prepare('SELECT COUNT(*) AS n FROM recipe_steps').get()).toEqual({ n: 0 });
    });

    it('gives nothing for an unknown recipe', () => {
      expect(db.recipes.remove('00000000-0000-4000-8000-000000000099')).toBeUndefined();
    });
  });

  describe('photo', () => {
    it('sets a photo and gives the one it replaces', () => {
      const recipe = db.recipes.create(content(), MANUAL);
      const first = db.recipes.setPhoto(recipe.id, 'a.jpg');
      expect(first.previous).toBeNull();
      expect(first.recipe.hasPhoto).toBe(true);
      expect(db.recipes.photo(recipe.id)).toBe('a.jpg');
      expect(db.recipes.setPhoto(recipe.id, 'b.png').previous).toBe('a.jpg');
      expect(db.recipes.photos()).toEqual(['b.png']);
    });

    it('clears the photo and gives the one it was', () => {
      const recipe = db.recipes.create(content(), MANUAL);
      db.recipes.setPhoto(recipe.id, 'a.jpg');
      expect(db.recipes.clearPhoto(recipe.id)).toBe('a.jpg');
      expect(db.recipes.get(recipe.id)?.hasPhoto).toBe(false);
      expect(db.recipes.photo(recipe.id)).toBeNull();
      expect(db.recipes.clearPhoto(recipe.id)).toBeNull();
    });

    it('refuses an unknown recipe', () => {
      const unknown = '00000000-0000-4000-8000-000000000099';
      expect(refusal(() => db.recipes.setPhoto(unknown, 'a.jpg'))).toBe('recipe_not_found');
      expect(refusal(() => db.recipes.clearPhoto(unknown))).toBe('recipe_not_found');
      expect(db.recipes.photo(unknown)).toBeUndefined();
    });
  });

  describe('list', () => {
    function create(title: string, overrides: Partial<RecipeContent> = {}) {
      return db.recipes.create(content({ title, ...overrides }), MANUAL);
    }

    it('gives summaries, the most recently cooked or added first', () => {
      const first = create('Premier');
      const second = create('Deuxième');
      const third = create('Troisième');
      db.recipes.cooked(first.id);
      expect(db.recipes.list({}).map(({ title }) => title)).toEqual([
        'Premier',
        'Troisième',
        'Deuxième',
      ]);
      expect(db.recipes.list({})[1]).toEqual({
        id: third.id,
        title: 'Troisième',
        prepMinutes: 15,
        cookMinutes: 25,
        servings: 4,
        category: 'main',
        rating: null,
        again: false,
        hasPhoto: false,
      });
      expect(second.id).toBeDefined();
    });

    it('searches the titles and the names of the ingredients, without case nor accents', () => {
      create('Crème brûlée', {
        ingredients: [{ quantity: 4, unit: null, name: 'jaunes d’œufs', detail: null }],
      });
      create('Curry');
      const titles = (query: string) => db.recipes.list({ query }).map(({ title }) => title);
      expect(titles('CREME')).toEqual(['Crème brûlée']);
      expect(titles('oeufs')).toEqual(['Crème brûlée']);
      expect(titles("jaunes d'œufs")).toEqual(['Crème brûlée']);
      expect(titles('lait de coco')).toEqual(['Curry']);
      expect(titles('cor')).toEqual(['Curry']);
      expect(titles('pizza')).toEqual([]);
      // The search is a parameter, never SQL.
      expect(titles("' OR 1=1 --")).toEqual([]);
      expect(titles('%')).toEqual([]);
    });

    it('searches the ingredients as they are once rewritten', () => {
      const recipe = create('Curry');
      db.recipes.update(
        recipe.id,
        content({ ingredients: [{ quantity: 1, unit: null, name: 'patate douce', detail: null }] }),
      );
      expect(db.recipes.list({ query: 'patate' })).toHaveLength(1);
      expect(db.recipes.list({ query: 'corail' })).toHaveLength(0);
    });

    it('filters by kind of dish, favorites, « à refaire » and total time', () => {
      const dessert = create('Tarte', { category: 'dessert', prepMinutes: 20, cookMinutes: 40 });
      const quick = create('Salade', { category: 'starter', prepMinutes: 10, cookMinutes: null });
      const unknown = create('Mystère', { prepMinutes: null, cookMinutes: null });
      const loved = create('Curry');
      db.recipes.mark(loved.id, { rating: 5 });
      db.recipes.mark(quick.id, { rating: 4, again: true });
      db.recipes.mark(dessert.id, { rating: 3 });
      const titles = (filters: Parameters<typeof db.recipes.list>[0]) =>
        db.recipes.list(filters).map(({ title }) => title);
      expect(titles({ category: 'dessert' })).toEqual(['Tarte']);
      expect(titles({ favorites: true })).toEqual(['Curry', 'Salade']);
      expect(titles({ favorites: false })).toEqual(['Mystère', 'Tarte']);
      expect(titles({ again: false })).toEqual(['Curry', 'Mystère', 'Tarte']);
      expect(titles({ again: true })).toEqual(['Salade']);
      expect(titles({ maxMinutes: 30 })).toEqual(['Salade']);
      expect(titles({ maxMinutes: 60 })).toEqual(['Curry', 'Salade', 'Tarte']);
      expect(titles({ favorites: true, maxMinutes: 30, query: 'sal' })).toEqual(['Salade']);
      expect(titles({ favorites: true, category: 'dessert' })).toEqual([]);
      expect(unknown.id).toBeDefined();
    });
  });

  describe('origins', () => {
    it('gives the title, the address and the date of every recipe, for the duplicates', () => {
      const manual = db.recipes.create(content({ title: 'Gratin' }), MANUAL);
      const link = db.recipes.create(content({ title: 'Tarte' }), {
        kind: 'link',
        url: 'https://exemple.fr/tarte',
        site: 'exemple.fr',
      });
      expect(db.recipes.origins()).toEqual([
        { id: manual.id, title: 'Gratin', url: null, createdAt: manual.createdAt },
        { id: link.id, title: 'Tarte', url: 'https://exemple.fr/tarte', createdAt: link.createdAt },
      ]);
    });
  });

  describe('count', () => {
    it('counts the recipes', () => {
      expect(db.recipes.count()).toBe(0);
      const recipe = db.recipes.create(content(), MANUAL);
      db.recipes.create(content(), MANUAL);
      expect(db.recipes.count()).toBe(2);
      db.recipes.remove(recipe.id);
      expect(db.recipes.count()).toBe(1);
    });
  });

  describe('erased content, while the server runs', () => {
    /** Whether the database file or its write-ahead log holds `marker`, read with the base open. */
    function stored(file: string, marker: string): boolean {
      return [file, `${file}-wal`]
        .filter((candidate) => fs.existsSync(candidate))
        .some((candidate) => fs.readFileSync(candidate).includes(Buffer.from(marker)));
    }

    it('leaves no trace of a removed recipe, a rewritten step nor a changed note', () => {
      const { db: recipeDb, file } = fileDb();
      const recipe = recipeDb.recipes.create(
        content({ steps: [{ text: 'Étape effacée zqxjkv', durationSeconds: null }] }),
        MANUAL,
      );
      expect(stored(file, 'Étape effacée zqxjkv')).toBe(true);
      recipeDb.recipes.update(recipe.id, content());
      expect(stored(file, 'Étape effacée zqxjkv')).toBe(false);
      recipeDb.recipes.mark(recipe.id, { note: 'Remarque effacée zqxjkv' });
      recipeDb.recipes.mark(recipe.id, { note: null });
      expect(stored(file, 'Remarque effacée zqxjkv')).toBe(false);
      recipeDb.recipes.update(recipe.id, content({ title: 'Titre effacé zqxjkv' }));
      recipeDb.recipes.remove(recipe.id);
      expect(stored(file, 'Titre effacé zqxjkv')).toBe(false);
    });
  });
});
