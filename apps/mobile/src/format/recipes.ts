import {
  formatQuantity,
  MAX_RECIPE_INGREDIENTS,
  MAX_RECIPE_MINUTES,
  MAX_RECIPE_SERVINGS,
  MAX_RECIPE_STEPS,
  MAX_RECIPE_TITLE_LENGTH,
  MIN_RECIPE_SERVINGS,
  parseIngredientLine,
  RECIPE_CATEGORY_LABELS,
  recipeContentSchema,
  stepDuration,
  type Recipe,
  type RecipeCategory,
  type RecipeContent,
  type RecipeIngredient,
  type RecipeSource,
  type RecipeStep,
  type RecipeSummary,
} from '@murphy/shared';

import { countedLength } from './textLength';

/*
 * The texts of the Cuisine page, of a recipe and of the entry « Cuisine » in the tools menu (#586),
 * as the mockup writes them (`docs/superpowers/specs/maquettes/2026-12-29-carnet-recettes.html`,
 * sections 1, 2 and 4). The texts of a recipe come from anywhere: shown as plain text only.
 */

/**
 * The message made ready for a recipe from a link: « Depuis un lien » of the Cuisine page (#586),
 * the address pasted after it, and a page shared from the browser (#587), its address put there.
 */
export const RECIPE_LINK_MESSAGE = 'Garde cette recette ';

/** The total time of the filter « ≤ 30 min », in minutes. */
export const QUICK_RECIPE_MINUTES = 30;

/** The count of the entry « Cuisine » of the tools menu: « 12 recettes ». */
export function recipeCountLabel(count: number): string {
  if (count === 0) return 'aucune recette';
  return count === 1 ? '1 recette' : `${String(count)} recettes`;
}

/** A time in minutes: « 35 min », « 1 h », « 1 h 20 ». */
export function minutesLabel(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest).padStart(2, '0')}`;
}

/** The preparation and the cooking together, `null` when neither is known. */
export function recipeTotalMinutes(recipe: {
  prepMinutes: number | null;
  cookMinutes: number | null;
}): number | null {
  if (recipe.prepMinutes === null && recipe.cookMinutes === null) return null;
  return (recipe.prepMinutes ?? 0) + (recipe.cookMinutes ?? 0);
}

/**
 * The times of the recipe's screen: « 15 min + 20 min de cuisson », or one of them alone, named;
 * `null` when none is known. A cooking of 0 minutes is no cooking.
 */
export function recipeTimesLabel(
  prepMinutes: number | null,
  cookMinutes: number | null,
): string | null {
  const cook = cookMinutes !== null && cookMinutes > 0 ? cookMinutes : null;
  if (prepMinutes !== null && cook !== null) {
    return `${minutesLabel(prepMinutes)} + ${minutesLabel(cook)} de cuisson`;
  }
  if (prepMinutes !== null) return `${minutesLabel(prepMinutes)} de préparation`;
  if (cook !== null) return `${minutesLabel(cook)} de cuisson`;
  return null;
}

/** The duration a step gives, for its timer: « 45 s », « 5 min », « 1 min 30 », « 1 h 30 ». */
export function stepDurationLabel(seconds: number): string {
  if (seconds < 60) return `${String(seconds)} s`;
  if (seconds >= 3600) return minutesLabel(Math.round(seconds / 60));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${String(minutes)} min` : `${String(minutes)} min ${String(rest)}`;
}

/** « 1 part », « 4 parts ». */
export function servingsLabel(servings: number): string {
  return servings === 1 ? '1 part' : `${String(servings)} parts`;
}

/**
 * What a recipe of a list says to screen readers, in one go (a row of the Cuisine page, a small
 * card of Murphy's search): the title, the time, the servings, the stars (or the kind of dish
 * before any), and « à refaire ».
 */
export function recipeSummaryLabel(summary: RecipeSummary): string {
  const total = recipeTotalMinutes(summary);
  return [
    summary.title,
    total === null ? null : minutesLabel(total),
    servingsLabel(summary.servings),
    summary.rating === null
      ? RECIPE_CATEGORY_LABELS[summary.category]
      : `${String(summary.rating)} ${summary.rating === 1 ? 'étoile' : 'étoiles'} sur 5`,
    summary.again ? 'à refaire' : null,
  ]
    .filter((part) => part !== null)
    .join(', ');
}

/** The quantity of an ingredient and its unit, in French: « 300 g », « ½ c. à s. »; none, empty. */
export function ingredientQuantityLabel(quantity: number | null, unit: string | null): string {
  return [formatQuantity(quantity), unit ?? ''].filter((part) => part !== '').join(' ');
}

/**
 * An ingredient as a line of the form, to modify a recipe: « 250 g farine », its detail after a
 * comma. The form keeps the ingredient as it was when its line did not change.
 */
export function ingredientLine(ingredient: RecipeIngredient): string {
  const line = [ingredientQuantityLabel(ingredient.quantity, ingredient.unit), ingredient.name]
    .filter((part) => part !== '')
    .join(' ');
  return ingredient.detail === null ? line : `${line}, ${ingredient.detail}`;
}

/**
 * How the form understood a line (`parseIngredientLine`), for the line « Compris : … » under the
 * ingredients: « 250 · g · farine ».
 */
export function parsedIngredientLabel(ingredient: RecipeIngredient): string {
  return [formatQuantity(ingredient.quantity), ingredient.unit, ingredient.name, ingredient.detail]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

const SOURCES: Readonly<Record<Exclude<RecipeSource['kind'], 'link'>, string>> = {
  manual: 'Écrite à la main',
  murphy: 'Proposée par Murphy',
  photo: 'Lue sur une photo',
};

const MONTHS = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
] as const;

/** A day of the phone's calendar: « 12 déc. », with its year when it is not this one. */
export function dayLabel(iso: string, now: Date): string {
  const date = new Date(iso);
  const day = `${String(date.getDate())} ${MONTHS[date.getMonth()] ?? ''}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${String(date.getFullYear())}`;
}

/**
 * Where a recipe comes from, and the day it was kept: « Depuis exemple-recettes.fr · gardée le
 * 12 déc. ».
 */
export function recipeSourceLabel(
  source: RecipeSource,
  createdAt: string,
  now: Date = new Date(),
): string {
  const origin = source.kind === 'link' ? `Depuis ${source.site}` : SOURCES[source.kind];
  return `${origin} · gardée le ${dayLabel(createdAt, now)}`;
}

/** Said when an address names no recipe (the recipe's screen, its form), as the server says it. */
export const RECIPE_NOT_FOUND = 'Recette introuvable.';

/** The fields of the form of a recipe (`/recipes/edit`), as written: the lines and the numbers. */
export interface RecipeForm {
  title: string;
  servings: string;
  /** In minutes; empty when not known. */
  prep: string;
  cook: string;
  category: RecipeCategory;
  /** One ingredient a line. */
  ingredients: string;
  /** One step a line. */
  steps: string;
}

/** A new recipe: 4 servings, a main dish, the rest to write. */
export const EMPTY_RECIPE_FORM: RecipeForm = Object.freeze({
  title: '',
  servings: '4',
  prep: '',
  cook: '',
  category: 'main',
  ingredients: '',
  steps: '',
});

/** The form of a recipe to modify, filled from it. */
export function recipeFormOf(recipe: Recipe): RecipeForm {
  return {
    title: recipe.title,
    servings: String(recipe.servings),
    prep: recipe.prepMinutes === null ? '' : String(recipe.prepMinutes),
    cook: recipe.cookMinutes === null ? '' : String(recipe.cookMinutes),
    category: recipe.category,
    ingredients: recipe.ingredients.map(ingredientLine).join('\n'),
    steps: recipe.steps.map((step) => step.text).join('\n'),
  };
}

/** The lines of a field that hold something, trimmed. */
function formLines(text: string): string[] {
  return text
    .split(/\r\n|\r|\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** A whole number written in a field, or `NaN`. */
function wholeNumber(text: string): number {
  return /^\d{1,6}$/u.test(text.trim()) ? Number(text.trim()) : Number.NaN;
}

/** A time of the form: empty is unknown (`null`), else whole minutes up to a week, or `NaN`. */
function minutes(text: string): number | null {
  if (text.trim() === '') return null;
  const value = wholeNumber(text);
  return value <= MAX_RECIPE_MINUTES ? value : Number.NaN;
}

/**
 * The items of the lines of a field, each line left as it was keeping the item of `original` it
 * came from (a detail or a duration given by Murphy included), the others made anew. A line still
 * at its place keeps the item of that place, so that of two lines alike, the one changed does not
 * take what the other had; a line moved keeps the first item alike not kept yet.
 */
function keptItems<T>(
  lines: readonly string[],
  original: readonly T[],
  lineOf: (item: T) => string,
  make: (line: string) => T,
): T[] {
  const atPlace = original.map((item, index) => lines[index] === lineOf(item));
  const taken = [...atPlace];
  return lines.map((line, index) => {
    const there = original[index];
    if (there !== undefined && atPlace[index] === true) return there;
    const found = original.findIndex(
      (item, other) => taken[other] !== true && lineOf(item) === line,
    );
    const kept = original[found];
    if (kept === undefined) return make(line);
    taken[found] = true;
    return kept;
  });
}

/** The ingredients of the field, as `readRecipeForm` sends them and the line « Compris » shows. */
export function formIngredients(
  text: string,
  original: readonly RecipeIngredient[] = [],
): RecipeIngredient[] {
  return keptItems(formLines(text), original, ingredientLine, parseIngredientLine);
}

/** The steps of the field, with their durations, as `readRecipeForm` sends them. */
export function formSteps(text: string, original: readonly RecipeStep[] = []): RecipeStep[] {
  return keptItems(
    formLines(text),
    original,
    (step) => step.text,
    (line) => ({ text: line, durationSeconds: stepDuration(line) }),
  );
}

/** What the form gives: the recipe to send, or why it cannot be kept yet, in French. */
export type RecipeFormRead = { ok: true; content: RecipeContent } | { ok: false; message: string };

/**
 * Reads the form as the recipe to send (`POST /recipes`, `PUT /recipes/:id`): each line of the
 * ingredients understood by `parseIngredientLine`, each step with the duration `stepDuration`
 * reads in it. A line that did not change keeps the ingredient or the step of `original`. The
 * first fault is said, as the form shows it.
 */
export function readRecipeForm(form: RecipeForm, original?: Recipe): RecipeFormRead {
  const refuse = (message: string): RecipeFormRead => ({ ok: false, message });
  const title = form.title.trim();
  if (title === '') return refuse('Donne un titre à la recette.');
  if (countedLength(title) > MAX_RECIPE_TITLE_LENGTH) {
    return refuse(`Le titre dépasse ${String(MAX_RECIPE_TITLE_LENGTH)} caractères.`);
  }
  const servings = wholeNumber(form.servings);
  if (!(servings >= MIN_RECIPE_SERVINGS && servings <= MAX_RECIPE_SERVINGS)) {
    return refuse(
      `Le nombre de parts va de ${String(MIN_RECIPE_SERVINGS)} à ${String(MAX_RECIPE_SERVINGS)}.`,
    );
  }
  const prepMinutes = minutes(form.prep);
  const cookMinutes = minutes(form.cook);
  if (Number.isNaN(prepMinutes) || Number.isNaN(cookMinutes)) {
    return refuse('Les temps se donnent en minutes entières, une semaine au plus.');
  }
  const ingredientLines = formLines(form.ingredients);
  if (ingredientLines.length === 0) return refuse('Ajoute au moins un ingrédient.');
  if (ingredientLines.length > MAX_RECIPE_INGREDIENTS) {
    return refuse(`Une recette a ${String(MAX_RECIPE_INGREDIENTS)} ingrédients au plus.`);
  }
  const stepLines = formLines(form.steps);
  if (stepLines.length === 0) return refuse('Ajoute au moins une étape.');
  if (stepLines.length > MAX_RECIPE_STEPS) {
    return refuse(`Une recette a ${String(MAX_RECIPE_STEPS)} étapes au plus.`);
  }
  const ingredients = formIngredients(form.ingredients, original?.ingredients);
  const steps = formSteps(form.steps, original?.steps);
  const parsed = recipeContentSchema.safeParse({
    title,
    servings,
    prepMinutes,
    cookMinutes,
    category: form.category,
    ingredients,
    steps,
  });
  return parsed.success
    ? { ok: true, content: parsed.data }
    : refuse('Une étape ou un ingrédient est trop long.');
}
