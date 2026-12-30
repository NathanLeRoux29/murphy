import { z } from 'zod';
import { AISLES, aisleSchema, type Aisle } from './aisles';
import { AISLE_WORDS } from './aisleWords';
import { calendarDaySchema } from './days';
import { MAX_LIST_ITEM_LENGTH, MAX_LIST_ITEMS_PER_LIST } from './lists';
import { MEALS, type MealSlot } from './meals';
import { formatQuantity, scaleQuantity } from './recipeQuantities';
import {
  canonicalUnit,
  ingredientNameKey,
  ingredientWords,
  parseIngredientLine,
  recipeSearchKey,
} from './recipeText';
import {
  MAX_RECIPE_INGREDIENT_NAME_LENGTH,
  MAX_RECIPE_QUANTITY,
  MAX_RECIPE_UNIT_LENGTH,
  type Recipe,
} from './recipes';
import { cleanLine, cleanLineSchema, shortenedLine } from './text';

/**
 * The name of the list the shopping of the week goes to (`POST /meals/shopping`), created with it
 * when there is none; the app shows it by aisle.
 */
export const SHOPPING_LIST_NAME = 'Courses';

/** What `shoppingNeeds` reads of a recipe. */
export type ShoppingRecipe = Pick<Recipe, 'id' | 'title' | 'servings' | 'ingredients'>;

/** A quantity and its unit: either may be missing (« sel », « 3 œufs »). */
export interface Amount {
  quantity: number | null;
  unit: string | null;
}

/**
 * An ingredient to buy for the meals of a week: its quantities added, in the most readable unit,
 * its aisle guessed (`guessAisle`), and the titles of the recipes it comes from.
 */
export interface ShoppingNeed extends Amount {
  name: string;
  aisle: Aisle | null;
  from: string[];
}

interface Measure {
  unit: string;
  family: 'mass' | 'volume';
  /** In grams or millilitres. */
  factor: number;
}

/**
 * The units that add up although they differ, keyed as `canonicalUnit` writes them: the gram and
 * its multiples, the litre and its parts.
 */
const MEASURES: ReadonlyMap<string, Measure> = new Map(
  Object.entries({
    mg: { unit: 'mg', family: 'mass', factor: 0.001 },
    g: { unit: 'g', family: 'mass', factor: 1 },
    kg: { unit: 'kg', family: 'mass', factor: 1000 },
    ml: { unit: 'ml', family: 'volume', factor: 1 },
    cl: { unit: 'cl', family: 'volume', factor: 10 },
    dl: { unit: 'dl', family: 'volume', factor: 100 },
    l: { unit: 'l', family: 'volume', factor: 1000 },
  } satisfies Record<string, Measure>),
);

/**
 * A unit as two are compared: as `parseIngredientLine` writes it back (`canonicalUnit`, the one
 * table of the units), else folded.
 */
function unitKey(unit: string | null): string | null {
  if (unit === null) return null;
  return canonicalUnit(unit) ?? recipeSearchKey(unit);
}

/** A sum without the noise of the floating point. */
function tidy(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * An amount of weight or volume, `base` grams or millilitres, in the unit that reads best: the
 * kilogram or the litre from 1 000 on; below, `kept` when one unit was added to itself, else the
 * gram, the centilitre when it falls round, or the millilitre.
 */
function readableMeasure(base: number, family: Measure['family'], kept?: Measure): Amount {
  if (base >= 1000) return { quantity: tidy(base / 1000), unit: family === 'mass' ? 'kg' : 'l' };
  if (kept !== undefined) return { quantity: tidy(base / kept.factor), unit: kept.unit };
  if (family === 'mass') return { quantity: tidy(base), unit: 'g' };
  const centilitres = base / 10;
  return Math.abs(centilitres - Math.round(centilitres)) < 1e-9
    ? { quantity: Math.round(centilitres), unit: 'cl' }
    : { quantity: tidy(base), unit: 'ml' };
}

/** An amount alone in the unit that reads best: 1 200 g is 1,2 kg. */
function readable(amount: Amount): Amount {
  const key = unitKey(amount.unit);
  const measure = key === null ? undefined : MEASURES.get(key);
  if (amount.quantity === null || measure === undefined) return amount;
  return readableMeasure(amount.quantity * measure.factor, measure.family, measure);
}

/**
 * The sum of two amounts, in the unit that reads best; `undefined` when they do not add up: the
 * same unit (or none on both sides), grams and kilograms, millilitres to litres. Two missing
 * quantities make one (« sel » and « sel »), a missing one and a quantity never do. The rule of
 * the shopping, and of the pantry (`mergePantryAmount`).
 */
export function addAmounts(a: Amount, b: Amount): Amount | undefined {
  const keyA = unitKey(a.unit);
  const keyB = unitKey(b.unit);
  if (a.quantity === null || b.quantity === null) {
    return a.quantity === null && b.quantity === null && keyA === keyB ? a : undefined;
  }
  const measureA = keyA === null ? undefined : MEASURES.get(keyA);
  const measureB = keyB === null ? undefined : MEASURES.get(keyB);
  if (keyA === keyB) {
    if (measureA === undefined) return { quantity: tidy(a.quantity + b.quantity), unit: a.unit };
    return readableMeasure((a.quantity + b.quantity) * measureA.factor, measureA.family, measureA);
  }
  if (measureA === undefined || measureB === undefined) return undefined;
  if (measureA.family !== measureB.family) return undefined;
  const base = a.quantity * measureA.factor + b.quantity * measureB.factor;
  return readableMeasure(base, measureA.family);
}

/**
 * The quantity of `amount` in `unit`, not rounded (500 g in `kg` is 0,5): the same unit (or none
 * on both sides) as it is, grams and kilograms, millilitres to litres converted. `undefined`
 * without a quantity, or when the units do not go together, as `addAmounts` says.
 */
export function amountIn(amount: Amount, unit: string | null): number | undefined {
  if (amount.quantity === null) return undefined;
  const keyFrom = unitKey(amount.unit);
  const keyTo = unitKey(unit);
  if (keyFrom === keyTo) return amount.quantity;
  const measureFrom = keyFrom === null ? undefined : MEASURES.get(keyFrom);
  const measureTo = keyTo === null ? undefined : MEASURES.get(keyTo);
  if (measureFrom === undefined || measureTo === undefined) return undefined;
  if (measureFrom.family !== measureTo.family) return undefined;
  return (amount.quantity * measureFrom.factor) / measureTo.factor;
}

/**
 * What is left of `from` once `taken` is gone, in the unit of `from` (« 45 cl » less « 20 cl » is
 * 25 cl, « 1 l » less « 25 cl » 0,75 l), to the thousandth: zero or less when `taken` is as much
 * or more. `undefined` when either has no quantity, or when their units do not go together
 * (`amountIn`).
 */
export function subtractAmounts(from: Amount, taken: Amount): Amount | undefined {
  const gone = amountIn(taken, from.unit);
  if (from.quantity === null || gone === undefined) return undefined;
  return { quantity: tidy(from.quantity - gone), unit: from.unit };
}

/**
 * The ingredients to buy for the recipe slots from the day `from` on: the days before are past,
 * and the leftovers are cooked with the slot they come from, whose `leftoverServings` count them.
 * Each recipe is recalculated for its servings and its leftovers (`scaleQuantity`); two
 * ingredients add up when their names are the same without case, accents nor simple plural
 * (`ingredientNameKey`) and their units go together (`addAmounts`). In the order of the week, then
 * of the ingredients; a recipe not given is skipped.
 */
export function shoppingNeeds(
  slots: readonly MealSlot[],
  recipes: readonly ShoppingRecipe[],
  from: string,
): ShoppingNeed[] {
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const ordered = [...slots].sort(
    (a, b) => a.date.localeCompare(b.date) || MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal),
  );
  const needs: ShoppingNeed[] = [];
  // The key of the name of each need, at its place.
  const keys: string[] = [];
  for (const slot of ordered) {
    if (slot.date < from || slot.recipe === null) continue;
    const recipe = byId.get(slot.recipe.id);
    if (recipe === undefined) continue;
    const servings = slot.recipe.servings + slot.leftoverServings;
    for (const { quantity, unit, name } of recipe.ingredients) {
      const amount = { quantity: scaleQuantity(quantity, unit, recipe.servings, servings), unit };
      const key = ingredientNameKey(name);
      const need = needs.find(
        (candidate, at) => keys[at] === key && addAmounts(candidate, amount) !== undefined,
      );
      if (need === undefined) {
        keys.push(key);
        needs.push({
          ...readable(amount),
          name,
          aisle: guessAisle(name),
          from: [recipe.title],
        });
        continue;
      }
      Object.assign(need, addAmounts(need, amount));
      if (!need.from.includes(recipe.title)) need.from.push(recipe.title);
    }
  }
  return needs;
}

/** The aisle of each word or phrase of `AISLE_WORDS`, keyed as a name is (`ingredientNameKey`). */
const AISLE_BY_KEY: ReadonlyMap<string, Aisle> = new Map(
  AISLES.flatMap((aisle) =>
    AISLE_WORDS[aisle]
      .split(',')
      .map((word) => ingredientNameKey(word))
      .filter((key) => key !== '')
      .map((key) => [key, aisle] as const),
  ),
);

/** The most words of a phrase of `AISLE_WORDS`. */
const LONGEST_PHRASE = Math.max(...[...AISLE_BY_KEY.keys()].map((key) => key.split(' ').length));

/**
 * The aisle an item of shopping is likely found in, guessed from a dictionary of common French
 * words (`AISLE_WORDS`), without case, accents nor simple plural: « oignons » is `produce`,
 * « crème » `dairy`, « lardons » `butcher`; anything « surgelé » is `frozen`. The words are read
 * from the first, the longest phrase first (« lait de coco » before « lait »), so that « filet de
 * saumon » is found by « saumon ». `null` when no word is known.
 */
export function guessAisle(name: string): Aisle | null {
  const words = ingredientWords(name);
  if (words.some((word) => word.startsWith('surgel'))) return 'frozen';
  for (let start = 0; start < words.length; start++) {
    for (let length = Math.min(LONGEST_PHRASE, words.length - start); length > 0; length--) {
      const aisle = AISLE_BY_KEY.get(words.slice(start, start + length).join(' '));
      if (aisle !== undefined) return aisle;
    }
  }
  return null;
}

/** What is usually in the cupboard already: the names a staple begins with. */
const STAPLES = [
  'sel',
  'gros sel',
  'fleur de sel',
  'poivre',
  'huile',
  'vinaigre',
  'épices',
  'quatre-épices',
  'mélange d’épices',
  'cumin',
  'graines de cumin',
  'paprika',
  'curcuma',
  'cannelle',
  'muscade',
  'noix de muscade',
  'curry',
  'origan',
  'herbes de Provence',
  'piment d’Espelette',
].map(ingredientNameKey);

/** Whether a name is of the aisles of the house or of the bathroom (« sel régénérant »). */
function notFood(name: string): boolean {
  const aisle = guessAisle(name);
  return aisle === 'home' || aisle === 'hygiene';
}

/**
 * Whether a name begins with one of `STAPLES` — salt, pepper, oil, vinegar, the spices — or with
 * one of `also` (folded by `ingredientNameKey`): « huile d'olive » is oil. Never a name of the
 * aisles of the house or of the bathroom. The one list of the staples: the pantry adds the sugar
 * and the flour to it (`alwaysInStock`).
 */
export function stapleName(name: string, also: readonly string[] = []): boolean {
  if (notFood(name)) return false;
  const key = ingredientNameKey(name);
  return [...STAPLES, ...also].some((staple) => key === staple || key.startsWith(`${staple} `));
}

/**
 * Whether an ingredient comes unchecked in « Faire les courses », as what one usually has: one
 * without a quantity (« sel, poivre »), salt, pepper, oil, vinegar and the spices (`stapleName`);
 * never one of the aisles of the house or of the bathroom.
 */
export function pantryStaple(ingredient: { quantity: number | null; name: string }): boolean {
  // Never what the house or the bathroom asks (« sel régénérant »).
  if (notFood(ingredient.name)) return false;
  return ingredient.quantity === null || stapleName(ingredient.name);
}

/**
 * The text of an item of a list for an ingredient: « 500 g farine », « 3 œufs », « sel »; the name
 * shortened, an ellipsis at its end, so that the item holds `MAX_LIST_ITEM_LENGTH` code points.
 */
export function shoppingItemText(need: Amount & { name: string }): string {
  const head =
    need.quantity === null
      ? ''
      : `${[formatQuantity(need.quantity), need.unit ?? ''].filter((part) => part !== '').join(' ')} `;
  return head + shortenedLine(need.name, MAX_LIST_ITEM_LENGTH - Array.from(head).length);
}

/**
 * An item already on the list « Courses » and an ingredient to buy, as one item: the text of the
 * item, read as an ingredient (`parseIngredientLine`), with the quantity added (« 200 g farine »
 * and 300 g of « farine » make « 500 g farine »), or as it was when neither has a quantity (« Sel »
 * and « sel »). `null` when they do not go together — other names, units that do not add up, a
 * quantity and none, an interval (« 2 à 3 tomates »), a free item (« Dentifrice ») — and the
 * ingredient is then a new item.
 */
export function mergeShoppingItem(
  existingText: string,
  need: Amount & { name: string },
): string | null {
  const existing = parseIngredientLine(existingText);
  if (existing.detail !== null) return null;
  if (ingredientNameKey(existing.name) !== ingredientNameKey(need.name)) return null;
  const sum = addAmounts(existing, need);
  if (sum === undefined) return null;
  if (sum.quantity === null) return cleanLine(existingText);
  return shoppingItemText({ ...sum, name: existing.name });
}

/** An amount as the routes answer it: a positive quantity or none, a unit or none. */
export const amountSchema = z.object({
  quantity: z.number().positive().nullable(),
  unit: z.string().nullable(),
});

/**
 * What the stock covers of a need of the shopping (`pantryCover`): all of it (`covered`, a product
 * without a quantity or enough of it), or part of it, `toBuy` being what is left to buy in the
 * unit of the need. `have` is what the stock holds of it.
 */
export const pantryCoverSchema = z.discriminatedUnion('covered', [
  z.object({ covered: z.literal(true), have: amountSchema }),
  z.object({ covered: z.literal(false), have: amountSchema, toBuy: amountSchema }),
]);

/**
 * An ingredient to buy as the routes answer it, with whether it comes unchecked (`pantryStaple`),
 * and what the stock covers of it (#617), `null` when nothing of it is in stock. The server always
 * sends `stock`; an answer without it reads as nothing in stock.
 */
export const shoppingNeedSchema = z.object({
  quantity: z.number().positive().nullable(),
  unit: z.string().nullable(),
  name: z.string().min(1),
  aisle: aisleSchema.nullable(),
  from: z.array(z.string()),
  staple: z.boolean(),
  stock: pantryCoverSchema.nullable().optional(),
});

/** The days `GET /meals/shopping` covers: a week (any day of it) from a day on, both optional. */
export const mealShoppingQuerySchema = z.object({
  start: calendarDaySchema.optional(),
  from: calendarDaySchema.optional(),
});

/**
 * The answer of `GET /meals/shopping`: the Monday of the week, the first day counted, how many
 * recipe slots were counted, and the ingredients to buy.
 */
export const mealShoppingResponseSchema = z.object({
  start: calendarDaySchema,
  from: calendarDaySchema,
  meals: z.int().min(0),
  needs: z.array(shoppingNeedSchema),
});

/** An ingredient the owner kept checked, sent to the list « Courses ». */
export const shoppingItemRequestSchema = z.object({
  quantity: z.number().positive().max(MAX_RECIPE_QUANTITY).nullable(),
  unit: z
    .string()
    .transform(cleanLine)
    .pipe(z.string().min(1).max(MAX_RECIPE_UNIT_LENGTH))
    .nullable(),
  name: cleanLineSchema(MAX_RECIPE_INGREDIENT_NAME_LENGTH),
  aisle: aisleSchema.nullable(),
});

/** The body of `POST /meals/shopping`: 1 to `MAX_LIST_ITEMS_PER_LIST` ingredients. */
export const mealShoppingAddRequestSchema = z.object({
  items: z.array(shoppingItemRequestSchema).min(1).max(MAX_LIST_ITEMS_PER_LIST),
});

/** The answer of `POST /meals/shopping`: the list « Courses », the items added and those updated. */
export const mealShoppingAddResponseSchema = z.object({
  listId: z.uuid(),
  added: z.int().min(0),
  updated: z.int().min(0),
});

export type ShoppingNeedResponse = z.infer<typeof shoppingNeedSchema>;
export type PantryCover = z.infer<typeof pantryCoverSchema>;
export type MealShoppingQuery = z.infer<typeof mealShoppingQuerySchema>;
export type MealShoppingResponse = z.infer<typeof mealShoppingResponseSchema>;
export type ShoppingItemRequest = z.infer<typeof shoppingItemRequestSchema>;
export type MealShoppingAddRequest = z.infer<typeof mealShoppingAddRequestSchema>;
export type MealShoppingAddResponse = z.infer<typeof mealShoppingAddResponseSchema>;
