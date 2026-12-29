import {
  MAX_RECIPE_DETAIL_LENGTH,
  MAX_RECIPE_INGREDIENT_NAME_LENGTH,
  MAX_RECIPE_INGREDIENTS,
  MAX_RECIPE_MINUTES,
  MAX_RECIPE_NOTE_LENGTH,
  MAX_RECIPE_SERVINGS,
  MAX_RECIPE_STEP_LENGTH,
  MAX_RECIPE_STEPS,
  MAX_RECIPE_TITLE_LENGTH,
  MAX_RECIPE_UNIT_LENGTH,
  MAX_RECIPES,
  MIN_RECIPE_SERVINGS,
  recipeContentSchema,
  recipeMarksSchema,
  recipeSearchKey,
  recipeSourceSchema,
  type Recipe,
  type RecipeCategory,
  type RecipeContent,
  type RecipeListQuery,
  type RecipeMarks,
  type RecipeSource,
  type RecipeSummary,
} from '@murphy/shared';
import { and, asc, count, desc, eq, gte, isNotNull, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { DrizzleDb } from './client';
import { mealSlots, recipeIngredients, recipes, recipeSteps } from './schema';

/**
 * Why the notebook refused a write: a recipe or a change it does not take (`invalid`), a full
 * notebook (`recipes_full`), or a recipe that is not there (`recipe_not_found`).
 */
export type RecipeRefusal = 'invalid' | 'recipes_full' | 'recipe_not_found';

/** A write the notebook refused, nothing written: its message is French, for the owner. */
export class RecipeError extends Error {
  constructor(
    readonly reason: RecipeRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'RecipeError';
  }
}

export const RECIPE_NOT_FOUND = 'Recette introuvable.';
const RECIPES_FULL = `Le carnet est plein (${String(MAX_RECIPES)} recettes) : supprime d'abord une recette.`;
const INVALID_RECIPE = 'Recette invalide.';

/** The French message of each field of a recipe or of its marks the shared schemas refused. */
const FIELD_MESSAGES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    title: `Le titre doit contenir entre 1 et ${String(MAX_RECIPE_TITLE_LENGTH)} caractères.`,
    servings: `Le nombre de parts doit être un entier de ${String(MIN_RECIPE_SERVINGS)} à ${String(MAX_RECIPE_SERVINGS)}.`,
    prepMinutes: `Les temps de préparation et de cuisson sont des minutes entières, de 0 à ${String(MAX_RECIPE_MINUTES)}, ou null.`,
    cookMinutes: `Les temps de préparation et de cuisson sont des minutes entières, de 0 à ${String(MAX_RECIPE_MINUTES)}, ou null.`,
    category: 'Type de plat inconnu.',
    ingredients: `Il faut de 1 à ${String(MAX_RECIPE_INGREDIENTS)} ingrédients, chacun avec un nom de 1 à ${String(MAX_RECIPE_INGREDIENT_NAME_LENGTH)} caractères, une unité de ${String(MAX_RECIPE_UNIT_LENGTH)} et un détail de ${String(MAX_RECIPE_DETAIL_LENGTH)} caractères au plus, et une quantité positive ou null.`,
    steps: `Il faut de 1 à ${String(MAX_RECIPE_STEPS)} étapes, chacune de 1 à ${String(MAX_RECIPE_STEP_LENGTH)} caractères, avec une durée d'une seconde à un jour, ou null.`,
    rating: 'Les étoiles vont de 1 à 5, ou null.',
    again: '« À refaire » doit être vrai ou faux.',
    note: `La remarque contient ${String(MAX_RECIPE_NOTE_LENGTH)} caractères au plus.`,
  }),
);

/** The French message of a refusal of the shared schemas: that of its first field, if known. */
export function recipeIssueMessage(error: z.ZodError): string {
  for (const issue of error.issues) {
    const message = FIELD_MESSAGES.get(String(issue.path[0]));
    if (message !== undefined) return message;
  }
  return INVALID_RECIPE;
}

/** `value` parsed by `schema`, or a refusal with the message of its first field. */
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new RecipeError('invalid', recipeIssueMessage(parsed.error));
  return parsed.data;
}

type RecipeRow = typeof recipes.$inferSelect;

function iso(timestamp: number): string {
  return new Date(timestamp).toISOString();
}

/** The source of a row: the address and the site of a link, nothing else for the others. */
function toSource(row: RecipeRow): RecipeSource {
  return recipeSourceSchema.parse({
    kind: row.sourceKind,
    url: row.sourceUrl,
    site: row.sourceSite,
  });
}

function toSummary(row: RecipeRow): RecipeSummary {
  return {
    id: row.id,
    title: row.title,
    prepMinutes: row.prepMinutes,
    cookMinutes: row.cookMinutes,
    servings: row.servings,
    category: row.category as RecipeCategory,
    rating: row.rating,
    again: row.again,
    hasPhoto: row.photo !== null,
  };
}

/** The title and the names of the ingredients folded, one per line, for the search. */
function searchKey(content: RecipeContent): string {
  return [content.title, ...content.ingredients.map(({ name }) => name)]
    .map(recipeSearchKey)
    .join('\n');
}

export interface RecipeStore {
  /**
   * The summaries of the recipes the filters keep, the most recently cooked or added first. The
   * search looks in the titles and the names of the ingredients, without case nor accents; the
   * favorites have 4 or 5 stars; the total time counts only a recipe that gives one.
   */
  list(filters: RecipeListQuery): RecipeSummary[];
  count(): number;
  /**
   * The title, the address of the page (`null` but for a link) and the date of every recipe, in
   * the order they were added: what Murphy compares a recipe to keep with (« Déjà dans le carnet »).
   */
  origins(): { id: string; title: string; url: string | null; createdAt: string }[];
  /** A recipe, whole; `undefined` when there is none. */
  get(id: string): Recipe | undefined;
  /** A recipe created, checked by the shared schemas; refused when the notebook is full. */
  create(content: RecipeContent, source: RecipeSource): Recipe;
  /** The recipe written again, its ingredients and its steps in one transaction. */
  update(id: string, content: RecipeContent): Recipe;
  /** The stars, « à refaire » or the note changed, one at least. */
  mark(id: string, marks: RecipeMarks): Recipe;
  /** Notes the recipe cooked now (« Terminé »): it comes up first in the listing. */
  cooked(id: string): Recipe;
  /**
   * Removes a recipe, its ingredients and its steps: the name of its photo, whose file is the
   * caller's to erase, or `undefined` when there was none. The slots of the week that hold it keep
   * its title as their text (#598), their leftovers kept, in the same transaction.
   */
  remove(id: string): { photo: string | null } | undefined;
  /** Sets the name of the file of the photo: the recipe, and the name it replaced. */
  setPhoto(id: string, photo: string): { recipe: Recipe; previous: string | null };
  /** Takes the photo away: the name it was, `null` without one. */
  clearPhoto(id: string): string | null;
  /** The name of the photo of a recipe, `null` without one, `undefined` without the recipe. */
  photo(id: string): string | null | undefined;
  /** The names of every photo kept. */
  photos(): string[];
}

/**
 * `afterErase` runs once text has left the base (a recipe removed or written again, a note
 * changed), outside any transaction: it takes the text out of the write-ahead log too.
 */
export function createRecipeStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): RecipeStore {
  function findRow(id: string): RecipeRow | undefined {
    return db.select().from(recipes).where(eq(recipes.id, id)).get();
  }

  function requireRow(id: string): RecipeRow {
    const row = findRow(id);
    if (row === undefined) throw new RecipeError('recipe_not_found', RECIPE_NOT_FOUND);
    return row;
  }

  function toRecipe(row: RecipeRow): Recipe {
    const ingredients = db
      .select()
      .from(recipeIngredients)
      .where(eq(recipeIngredients.recipeId, row.id))
      .orderBy(asc(recipeIngredients.position))
      .all()
      .map(({ quantity, unit, name, detail }) => ({ quantity, unit, name, detail }));
    const steps = db
      .select()
      .from(recipeSteps)
      .where(eq(recipeSteps.recipeId, row.id))
      .orderBy(asc(recipeSteps.position))
      .all()
      .map(({ text, durationSeconds }) => ({ text, durationSeconds }));
    const { hasPhoto, ...summary } = toSummary(row);
    return {
      ...summary,
      ingredients,
      steps,
      source: toSource(row),
      hasPhoto,
      note: row.note,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      cookedAt: row.cookedAt === null ? null : iso(row.cookedAt),
    };
  }

  /** The ingredients and the steps of a recipe, written at their places: one of each at least. */
  function writeLists(id: string, content: RecipeContent): void {
    db.insert(recipeIngredients)
      .values(
        content.ingredients.map((ingredient, position) => ({
          recipeId: id,
          position,
          ...ingredient,
        })),
      )
      .run();
    db.insert(recipeSteps)
      .values(content.steps.map((step, position) => ({ recipeId: id, position, ...step })))
      .run();
  }

  function contentColumns(content: RecipeContent) {
    return {
      title: content.title,
      servings: content.servings,
      prepMinutes: content.prepMinutes,
      cookMinutes: content.cookMinutes,
      category: content.category,
      searchKey: searchKey(content),
    };
  }

  function recipeCount(): number {
    return db.select({ total: count() }).from(recipes).get()?.total ?? 0;
  }

  function filtersOf(filters: RecipeListQuery): SQL[] {
    const where: SQL[] = [];
    if (filters.query !== undefined) {
      // A parameter, never SQL: `instr` looks for the text as it is, `%` and `_` included.
      where.push(sql`instr(${recipes.searchKey}, ${recipeSearchKey(filters.query)}) > 0`);
    }
    if (filters.category !== undefined) where.push(eq(recipes.category, filters.category));
    if (filters.favorites === true) where.push(gte(recipes.rating, 4));
    if (filters.favorites === false) {
      where.push(sql`(${recipes.rating} IS NULL OR ${recipes.rating} < 4)`);
    }
    if (filters.again !== undefined) where.push(eq(recipes.again, filters.again));
    if (filters.maxMinutes !== undefined) {
      where.push(
        sql`(${recipes.prepMinutes} IS NOT NULL OR ${recipes.cookMinutes} IS NOT NULL)`,
        sql`COALESCE(${recipes.prepMinutes}, 0) + COALESCE(${recipes.cookMinutes}, 0) <= ${filters.maxMinutes}`,
      );
    }
    return where;
  }

  return {
    list(filters) {
      return db
        .select()
        .from(recipes)
        .where(and(...filtersOf(filters)))
        .orderBy(
          desc(sql`MAX(COALESCE(${recipes.cookedAt}, 0), ${recipes.createdAt})`),
          desc(recipes.createdAt),
          asc(recipes.id),
        )
        .all()
        .map(toSummary);
    },
    count: recipeCount,
    origins() {
      return db
        .select({
          id: recipes.id,
          title: recipes.title,
          url: recipes.sourceUrl,
          createdAt: recipes.createdAt,
        })
        .from(recipes)
        .orderBy(asc(recipes.createdAt), asc(recipes.id))
        .all()
        .map((row) => ({ ...row, createdAt: iso(row.createdAt) }));
    },
    get(id) {
      const row = findRow(id);
      return row === undefined ? undefined : toRecipe(row);
    },
    create(content, source) {
      const recipe = checked(recipeContentSchema, content);
      const origin = checked(recipeSourceSchema, source);
      return db.transaction(() => {
        if (recipeCount() >= MAX_RECIPES) throw new RecipeError('recipes_full', RECIPES_FULL);
        const timestamp = now();
        const id = newId();
        const row = db
          .insert(recipes)
          .values({
            id,
            ...contentColumns(recipe),
            sourceKind: origin.kind,
            sourceUrl: origin.kind === 'link' ? origin.url : null,
            sourceSite: origin.kind === 'link' ? origin.site : null,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning()
          .get();
        writeLists(id, recipe);
        return toRecipe(row);
      });
    },
    update(id, content) {
      const recipe = checked(recipeContentSchema, content);
      const updated = db.transaction(() => {
        requireRow(id);
        db.delete(recipeIngredients).where(eq(recipeIngredients.recipeId, id)).run();
        db.delete(recipeSteps).where(eq(recipeSteps.recipeId, id)).run();
        db.update(recipes)
          .set({ ...contentColumns(recipe), updatedAt: now() })
          .where(eq(recipes.id, id))
          .run();
        writeLists(id, recipe);
        return toRecipe(requireRow(id));
      });
      // The old texts left the base.
      afterErase();
      return updated;
    },
    mark(id, marks) {
      const changes = checked(recipeMarksSchema, marks);
      const marked = db.transaction(() => {
        requireRow(id);
        db.update(recipes)
          .set({ ...changes, updatedAt: now() })
          .where(eq(recipes.id, id))
          .run();
        return toRecipe(requireRow(id));
      });
      // An old note left the base.
      if (changes.note !== undefined) afterErase();
      return marked;
    },
    cooked(id) {
      return db.transaction(() => {
        requireRow(id);
        db.update(recipes).set({ cookedAt: now() }).where(eq(recipes.id, id)).run();
        return toRecipe(requireRow(id));
      });
    },
    remove(id) {
      const removed = db.transaction(() => {
        const row = findRow(id);
        if (row === undefined) return undefined;
        db.update(mealSlots)
          .set({
            recipeId: null,
            text: row.title,
            servings: null,
            leftoverServings: 0,
            updatedAt: now(),
          })
          .where(eq(mealSlots.recipeId, id))
          .run();
        db.delete(recipes).where(eq(recipes.id, id)).run();
        return { photo: row.photo };
      });
      if (removed !== undefined) afterErase();
      return removed;
    },
    setPhoto(id, photo) {
      return db.transaction(() => {
        const row = requireRow(id);
        db.update(recipes).set({ photo, updatedAt: now() }).where(eq(recipes.id, id)).run();
        return { recipe: toRecipe(requireRow(id)), previous: row.photo };
      });
    },
    clearPhoto(id) {
      return db.transaction(() => {
        const row = requireRow(id);
        if (row.photo === null) return null;
        db.update(recipes).set({ photo: null, updatedAt: now() }).where(eq(recipes.id, id)).run();
        return row.photo;
      });
    },
    photo(id) {
      return db.select({ photo: recipes.photo }).from(recipes).where(eq(recipes.id, id)).get()
        ?.photo;
    },
    photos() {
      return db
        .select({ photo: recipes.photo })
        .from(recipes)
        .where(isNotNull(recipes.photo))
        .all()
        .flatMap(({ photo }) => (photo === null ? [] : [photo]));
    },
  };
}
