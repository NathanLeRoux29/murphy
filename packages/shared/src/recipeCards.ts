import { z } from 'zod';
import {
  MAX_RECIPE_NOTE_LENGTH,
  MAX_RECIPE_TITLE_LENGTH,
  recipeContentSchema,
  recipeSourceSchema,
  recipeSummarySchema,
} from './recipes';
import { recipeSearchKey } from './recipeText';
import { cleanLine, cleanLineSchema } from './text';

/** The most recipes a search of Murphy in the notebook gives (`recipes`, action search). */
export const MAX_RECIPES_FOUND = 10;

/** What follows the title of a copy (« Garder une copie » of a duplicate), before its number. */
const COPY_SUFFIX = ' (copie';

/** The title of the copy numbered `number`: « (copie) », then « (copie 2) »… within the limit. */
function copyTitle(title: string, number: number): string {
  const suffix = `${COPY_SUFFIX}${number === 1 ? '' : ` ${String(number)}`})`;
  const room = MAX_RECIPE_TITLE_LENGTH - Array.from(suffix).length;
  return `${Array.from(cleanLine(title)).slice(0, room).join('').trimEnd()}${suffix}`;
}

/**
 * The title of the copy of a recipe already in the notebook: the title followed by « (copie) »,
 * or « (copie 2) », « (copie 3) »… the first that no title of `taken` holds (without case nor
 * accents, as the search compares them), the title cut so that the whole keeps within
 * `MAX_RECIPE_TITLE_LENGTH` code points.
 */
export function recipeCopyTitle(title: string, taken: readonly string[] = []): string {
  const keys = new Set(taken.map(recipeSearchKey));
  // Each title taken holds one number at most: one of the first `taken.length + 1` is free.
  for (let number = 1; ; number++) {
    const copy = copyTitle(title, number);
    if (!keys.has(recipeSearchKey(copy))) return copy;
  }
}

/**
 * Why the card of a recipe to keep warns the owner: read on a photo (« Lue sur une photo : vérifie
 * les quantités »), or put in shape by Murphy from the text of a page (« Mise en forme par Murphy à
 * partir du texte de la page »).
 */
export const recipeWarningSchema = z.enum(['photo', 'page']);

/**
 * The recipe of the notebook the one to keep repeats: the same address (`url`), or the same title
 * without case nor accents (`title`). The card then reads « Déjà dans le carnet », with « Ouvrir »
 * (this recipe, by its `id`) and « Garder une copie »: confirming keeps the recipe under
 * `copyTitle`.
 */
export const recipeDuplicateSchema = z.object({
  id: z.uuid(),
  title: cleanLineSchema(MAX_RECIPE_TITLE_LENGTH),
  /** When it entered the notebook (« gardé le 12 déc. »). */
  createdAt: z.iso.datetime(),
  reason: z.enum(['url', 'title']),
  copyTitle: cleanLineSchema(MAX_RECIPE_TITLE_LENGTH),
});

/**
 * The card « Garder dans le carnet ? » (`recipes_save`): the whole recipe as confirming keeps it
 * (the mini-card and « Voir tout »), where it comes from, whether the photo of the site is
 * downloaded on confirmation (`sitePhoto`), the warning to show, and the recipe it repeats, if
 * any (`duplicate`: « Déjà dans le carnet »).
 */
export const recipeSaveCardSchema = z.object({
  kind: z.literal('save'),
  recipe: recipeContentSchema.extend({ source: recipeSourceSchema }),
  sitePhoto: z.boolean(),
  warning: recipeWarningSchema.nullable(),
  duplicate: recipeDuplicateSchema.nullable(),
});

/**
 * The card « Supprimer du carnet ? » (`recipes_delete`), in red: the recipe that goes, as the page
 * lists it, and when it entered the notebook (« gardé le 3 déc. »).
 */
export const recipeDeleteCardSchema = z.object({
  kind: z.literal('delete'),
  recipe: recipeSummarySchema.extend({ createdAt: z.iso.datetime() }),
});

/**
 * The part of an action's card (`actionProposalSchema`, under `recipe`) of Murphy's writes in the
 * notebook. Its texts may come from a page or a photo: the app shows them as plain text, never as
 * markup nor as instructions.
 */
export const recipeActionCardSchema = z.discriminatedUnion('kind', [
  recipeSaveCardSchema,
  recipeDeleteCardSchema,
]);

/**
 * A small change Murphy made directly (`recipes`, action update), for the bubble that opens on
 * before and after: the field changed, the place of the ingredient or the step (from 1), and the
 * texts as the app shows them — « 20 cl lait de coco » → « 25 cl lait de coco », « 4 étoiles »,
 * « à refaire »; `null` for what was not there (a first note).
 */
export const recipeChangeSchema = z.object({
  field: z.enum(['note', 'rating', 'again', 'servings', 'title', 'ingredient', 'step']),
  position: z.int().min(1).nullable(),
  before: z.string().max(MAX_RECIPE_NOTE_LENGTH).nullable(),
  after: z.string().max(MAX_RECIPE_NOTE_LENGTH).nullable(),
});

/**
 * The card of the bubble of Murphy's tool of the notebook (`recipes`), under `recipe` of the
 * bubble: the recipes a search found, as small cards that each open their recipe, or the small
 * change made, with before and after. A reading carries none. Absent from a refusal: the bubble
 * then fails, the reply's text tells the rest.
 */
export const recipeToolResultSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('found'),
    recipes: z.array(recipeSummarySchema).max(MAX_RECIPES_FOUND),
  }),
  z.object({
    action: z.literal('updated'),
    recipe: z.object({ id: z.uuid(), title: cleanLineSchema(MAX_RECIPE_TITLE_LENGTH) }),
    change: recipeChangeSchema,
  }),
]);

export type RecipeWarning = z.infer<typeof recipeWarningSchema>;
export type RecipeDuplicate = z.infer<typeof recipeDuplicateSchema>;
export type RecipeSaveCard = z.infer<typeof recipeSaveCardSchema>;
export type RecipeDeleteCard = z.infer<typeof recipeDeleteCardSchema>;
export type RecipeActionCard = z.infer<typeof recipeActionCardSchema>;
export type RecipeChange = z.infer<typeof recipeChangeSchema>;
export type RecipeToolResult = z.infer<typeof recipeToolResultSchema>;
