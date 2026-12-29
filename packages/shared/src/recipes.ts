import { z } from 'zod';
import { cleanLine, cleanLineSchema } from './text';

/** The most recipes the notebook holds. */
export const MAX_RECIPES = 500;

/** The longest title of a recipe, in code points once cleaned. */
export const MAX_RECIPE_TITLE_LENGTH = 120;

/** The servings of a recipe, and those the screen recalculates it for. */
export const MIN_RECIPE_SERVINGS = 1;
export const MAX_RECIPE_SERVINGS = 50;

/** The longest preparation or cooking time: a week, in minutes (a marinade, a dough that rests). */
export const MAX_RECIPE_MINUTES = 7 * 24 * 60;

/** The most ingredients and steps of one recipe. */
export const MAX_RECIPE_INGREDIENTS = 60;
export const MAX_RECIPE_STEPS = 40;

/** The longest name, unit and detail of an ingredient, in code points once cleaned. */
export const MAX_RECIPE_INGREDIENT_NAME_LENGTH = 120;
export const MAX_RECIPE_UNIT_LENGTH = 30;
export const MAX_RECIPE_DETAIL_LENGTH = 120;

/** The largest quantity of an ingredient. */
export const MAX_RECIPE_QUANTITY = 100_000;

/** The longest text of a step, in code points once cleaned. */
export const MAX_RECIPE_STEP_LENGTH = 1_000;

/** The longest duration of a step, in seconds: a day, as the longest timer. */
export const MAX_RECIPE_STEP_SECONDS = 24 * 60 * 60;

/** The longest note of the owner on a recipe, in code points once cleaned. */
export const MAX_RECIPE_NOTE_LENGTH = 2_000;

/** The longest address of the page a recipe comes from, and the longest name of its site. */
export const MAX_RECIPE_URL_LENGTH = 2_000;
export const MAX_RECIPE_SITE_LENGTH = 100;

/** The heaviest photo of a dish the server takes (`PUT /recipes/:id/photo`). */
export const MAX_RECIPE_PHOTO_BYTES = 5 * 1024 * 1024;

/** The types of photo of a dish the server takes, told by their first bytes. */
export const RECIPE_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** The kinds of dish, in the order of the filters. */
export const RECIPE_CATEGORIES = [
  'starter',
  'main',
  'dessert',
  'breakfast',
  'drink',
  'other',
] as const;

export const recipeCategorySchema = z.enum(RECIPE_CATEGORIES);

export type RecipeCategory = z.infer<typeof recipeCategorySchema>;

/** The kinds of dish as the app shows them. */
export const RECIPE_CATEGORY_LABELS: Readonly<Record<RecipeCategory, string>> = {
  starter: 'Entrée',
  main: 'Plat',
  dessert: 'Dessert',
  breakfast: 'Petit-déjeuner',
  drink: 'Boisson',
  other: 'Autre',
};

/** A one-line text, cleaned (`cleanLine`), at most `max` code points; empty, it is none. */
function optionalLineSchema(max: number) {
  return z
    .string()
    .transform(cleanLine)
    .pipe(z.string().max(max))
    .transform((value) => (value === '' ? null : value))
    .nullable();
}

/**
 * A text of several lines: each line cleaned as one (`cleanLine`), the blank lines beyond one in a
 * row removed, the edges trimmed.
 */
export function cleanRecipeNote(value: string): string {
  return value
    .split(/\r\n|\r|\n/u)
    .map(cleanLine)
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

/** The note of the owner on a recipe: several lines, 2 000 code points at most; empty, none. */
export const recipeNoteSchema = z
  .string()
  .transform(cleanRecipeNote)
  .pipe(z.string().max(MAX_RECIPE_NOTE_LENGTH))
  .transform((value) => (value === '' ? null : value))
  .nullable();

const minutesSchema = z.int().min(0).max(MAX_RECIPE_MINUTES).nullable();

/**
 * An ingredient: « 250 g de farine » is `{ quantity: 250, unit: 'g', name: 'farine' }`. The
 * quantity is `null` when there is none (« sel, poivre »), the unit too (« 3 œufs »); `detail`
 * adds what follows (« selon ton goût »).
 */
export const recipeIngredientSchema = z.object({
  quantity: z.number().positive().max(MAX_RECIPE_QUANTITY).nullable(),
  unit: optionalLineSchema(MAX_RECIPE_UNIT_LENGTH),
  name: cleanLineSchema(MAX_RECIPE_INGREDIENT_NAME_LENGTH),
  detail: optionalLineSchema(MAX_RECIPE_DETAIL_LENGTH),
});

/** A step, and the duration it gives, in seconds, for its timer (`null` without one). */
export const recipeStepSchema = z.object({
  text: cleanLineSchema(MAX_RECIPE_STEP_LENGTH),
  durationSeconds: z.int().min(1).max(MAX_RECIPE_STEP_SECONDS).nullable(),
});

const contentFields = {
  title: cleanLineSchema(MAX_RECIPE_TITLE_LENGTH),
  servings: z.int().min(MIN_RECIPE_SERVINGS).max(MAX_RECIPE_SERVINGS),
  prepMinutes: minutesSchema,
  cookMinutes: minutesSchema,
  category: recipeCategorySchema,
  ingredients: z.array(recipeIngredientSchema).min(1).max(MAX_RECIPE_INGREDIENTS),
  steps: z.array(recipeStepSchema).min(1).max(MAX_RECIPE_STEPS),
};

/**
 * What a recipe says, as the form writes it (`POST /recipes`, `PUT /recipes/:id`): its title, its
 * servings, its times, its kind of dish, its ingredients and its steps, in order.
 */
export const recipeContentSchema = z.object(contentFields);

/**
 * Where a recipe comes from: Murphy, a page (its address and its site), a photo of a book or a
 * card, or the hand of the owner. Only a page has an address and a site.
 */
export const recipeSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('link'),
    url: z.url({ protocol: /^https?$/ }).max(MAX_RECIPE_URL_LENGTH),
    site: cleanLineSchema(MAX_RECIPE_SITE_LENGTH),
  }),
  z.object({ kind: z.literal('murphy') }),
  z.object({ kind: z.literal('photo') }),
  z.object({ kind: z.literal('manual') }),
]);

const ratingSchema = z.int().min(1).max(5).nullable();

const marksFields = {
  /** The stars, 1 to 5, or `null` before the first. */
  rating: ratingSchema,
  /** « À refaire ». */
  again: z.boolean(),
  note: recipeNoteSchema,
};

// The dates are UTC with a `Z` suffix only (what `Date.toISOString()` produces); offsets are rejected.
/** A recipe of the notebook, whole, as the routes answer it (`GET /recipes/:id`). */
export const recipeSchema = z.object({
  id: z.uuid(),
  ...contentFields,
  source: recipeSourceSchema,
  /** Whether a photo of the dish is kept (`GET /recipes/:id/photo`). */
  hasPhoto: z.boolean(),
  ...marksFields,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  /** The last time it was cooked (« Terminé »), `null` before. */
  cookedAt: z.iso.datetime().nullable(),
});

/**
 * The small changes of the recipe screen (`PUT /recipes/:id`): the stars, « à refaire », the
 * note, one at least.
 */
export const recipeMarksSchema = z
  .object({
    rating: marksFields.rating.optional(),
    again: marksFields.again.optional(),
    note: marksFields.note.optional(),
  })
  .strict()
  .refine((marks) => Object.keys(marks).length > 0, { error: 'One change at least.' });

/** The keys of a recipe written whole. */
const CONTENT_KEYS = Object.keys(contentFields);

/**
 * The body of `PUT /recipes/:id`: the whole recipe written again by the form, or only marks — never
 * both mixed. A body holding one key of the content is read as the whole recipe (strict: no mark
 * beside it), any other as marks; a refusal keeps the path of the field refused, which the server
 * names in its message. The one definition of this rule: the route reads its body through it.
 */
export const recipeUpdateRequestSchema = z.unknown().transform((body, context) => {
  const refused = (error: z.ZodError) => {
    for (const { message, path } of error.issues) {
      context.addIssue({ code: 'custom', message, path, input: body });
    }
    return z.NEVER;
  };
  if (typeof body === 'object' && body !== null && CONTENT_KEYS.some((key) => key in body)) {
    const content = recipeContentSchema.strict().safeParse(body);
    return content.success
      ? { kind: 'content' as const, content: content.data }
      : refused(content.error);
  }
  const marks = recipeMarksSchema.safeParse(body);
  return marks.success ? { kind: 'marks' as const, marks: marks.data } : refused(marks.error);
});

/** A recipe as the listing shows it: enough for its line, no ingredient nor step. */
export const recipeSummarySchema = recipeSchema.pick({
  id: true,
  title: true,
  prepMinutes: true,
  cookMinutes: true,
  servings: true,
  category: true,
  rating: true,
  again: true,
  hasPhoto: true,
});

const flagSchema = z.enum(['true', 'false']).transform((value) => value === 'true');

/** The filters of the listing, as the store reads them. */
export interface RecipeFilters {
  query?: string | undefined;
  category?: RecipeCategory | undefined;
  favorites?: boolean | undefined;
  again?: boolean | undefined;
  maxMinutes?: number | undefined;
}

/**
 * The filters of the listing (`GET /recipes`), from the query string: a search in the titles and
 * the names of the ingredients, a kind of dish, the favorites (4 or 5 stars), « à refaire », and
 * the total time at most. An empty search is none.
 */
export const recipeListQuerySchema = z
  .object({
    query: z.string().transform(cleanLine).pipe(z.string().max(MAX_RECIPE_TITLE_LENGTH)).optional(),
    category: recipeCategorySchema.optional(),
    favorites: flagSchema.optional(),
    again: flagSchema.optional(),
    maxMinutes: z
      .string()
      .regex(/^\d{1,5}$/u)
      .transform(Number)
      .pipe(
        z
          .int()
          .min(1)
          .max(MAX_RECIPE_MINUTES * 2),
      )
      .optional(),
  })
  .transform(({ query, ...filters }): RecipeFilters =>
    query === undefined || query === '' ? filters : { query, ...filters },
  );

/** The answer of the listing (`GET /recipes`). */
export const recipeListResponseSchema = z.object({ recipes: z.array(recipeSummarySchema) });

/** The answer of the count (`GET /recipes/count`), for the menu of the tools. */
export const recipeCountResponseSchema = z.object({ count: z.int().min(0) });

export type RecipeIngredient = z.infer<typeof recipeIngredientSchema>;
export type RecipeStep = z.infer<typeof recipeStepSchema>;
export type RecipeContent = z.infer<typeof recipeContentSchema>;
export type RecipeSource = z.infer<typeof recipeSourceSchema>;
export type Recipe = z.infer<typeof recipeSchema>;
export type RecipeMarks = z.infer<typeof recipeMarksSchema>;
export type RecipeUpdateRequest = z.infer<typeof recipeUpdateRequestSchema>;
export type RecipeSummary = z.infer<typeof recipeSummarySchema>;
export type RecipeListQuery = z.infer<typeof recipeListQuerySchema>;
export type RecipeListResponse = z.infer<typeof recipeListResponseSchema>;
export type RecipeCountResponse = z.infer<typeof recipeCountResponseSchema>;
export type RecipePhotoType = (typeof RECIPE_PHOTO_TYPES)[number];
