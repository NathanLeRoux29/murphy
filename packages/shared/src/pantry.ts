import { z } from 'zod';
import type { Aisle } from './aisles';
import { addDays, calendarDaySchema, daysBetween } from './days';
import { listItemSchema } from './lists';
import { canonicalUnit, ingredientNameKey, ingredientWords } from './recipeText';
import {
  MAX_RECIPE_INGREDIENTS,
  MAX_RECIPE_QUANTITY,
  MAX_RECIPE_UNIT_LENGTH,
  type RecipeIngredient,
} from './recipes';
import {
  addAmounts,
  amountIn,
  guessAisle,
  stapleName,
  subtractAmounts,
  type Amount,
  type PantryCover,
} from './shopping';
import { cleanLine, cleanLineSchema } from './text';

/** The places of the stock, in the order the tab shows them: the fridge, the freezer, the cupboard. */
export const PANTRY_PLACES = ['fridge', 'freezer', 'pantry'] as const;

export const pantryPlaceSchema = z.enum(PANTRY_PLACES);

export type PantryPlace = z.infer<typeof pantryPlaceSchema>;

/** The places as the app shows them. */
export const PANTRY_PLACE_LABELS: Readonly<Record<PantryPlace, string>> = {
  fridge: 'Frigo',
  freezer: 'Congélateur',
  pantry: 'Placard',
};

/** The most products the stock holds. */
export const MAX_PANTRY_ITEMS = 500;

/** The longest name of a product, in code points once cleaned. */
export const MAX_PANTRY_NAME_LENGTH = 120;

/** « À finir vite » covers what is past and what expires up to `today` plus this many days. */
export const PANTRY_SOON_DAYS = 2;

/** The products « À finir vite » shows at most. */
export const PANTRY_SOON_LIMIT = 5;

/** The name of a product, one line of visible text. */
export const pantryNameSchema = cleanLineSchema(MAX_PANTRY_NAME_LENGTH);

/** A quantity of a product, as one of a recipe: positive, `MAX_RECIPE_QUANTITY` at most. */
export const pantryQuantitySchema = z.number().positive().max(MAX_RECIPE_QUANTITY);

/** A unit of a product, one line of 1 to `MAX_RECIPE_UNIT_LENGTH` code points. */
export const pantryUnitSchema = z
  .string()
  .transform(cleanLine)
  .pipe(z.string().min(1).max(MAX_RECIPE_UNIT_LENGTH));

/** A unit comes with a quantity (« 500 g »); a quantity may come without one (« 6 œufs »). */
export const UNIT_WITHOUT_QUANTITY = 'A unit comes with a quantity.';

/**
 * A product of the stock (#617): its name, a quantity and a unit or neither (a unit never without
 * a quantity), its place, the day it expires or `null`. The dates are UTC with a `Z` suffix.
 */
export const pantryItemSchema = z
  .object({
    id: z.uuid(),
    name: pantryNameSchema,
    quantity: pantryQuantitySchema.nullable(),
    unit: pantryUnitSchema.nullable(),
    place: pantryPlaceSchema,
    expiresOn: calendarDaySchema.nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .refine((item) => item.unit === null || item.quantity !== null, { error: UNIT_WITHOUT_QUANTITY });

/** The answer of `GET /pantry`: every product, by place, then by date, then by name. */
export const pantryListResponseSchema = z.object({ items: z.array(pantryItemSchema) });

/**
 * The body of `POST /pantry`: a name, and the rest optional — without a place, the server guesses
 * it (`guessPlace`).
 */
export const pantryAddRequestSchema = z
  .object({
    name: pantryNameSchema,
    quantity: pantryQuantitySchema.nullable().optional(),
    unit: pantryUnitSchema.nullable().optional(),
    place: pantryPlaceSchema.optional(),
    expiresOn: calendarDaySchema.nullable().optional(),
  })
  .refine((body) => body.unit == null || body.quantity != null, { error: UNIT_WITHOUT_QUANTITY });

/** The answer of `POST /pantry`: the product, and whether it joined one already there. */
export const pantryAddResponseSchema = z.object({ item: pantryItemSchema, merged: z.boolean() });

/**
 * The body of `PATCH /pantry/:id`: its name, its quantity (0 removes the product, `null` takes the
 * quantity and the unit away), its unit, its place, its date (`null` takes it away); one at least.
 */
export const pantryUpdateRequestSchema = z
  .object({
    name: pantryNameSchema.optional(),
    quantity: z.number().min(0).max(MAX_RECIPE_QUANTITY).nullable().optional(),
    unit: pantryUnitSchema.nullable().optional(),
    place: pantryPlaceSchema.optional(),
    expiresOn: calendarDaySchema.nullable().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    error: 'One change at least.',
  })
  .refine((body) => body.quantity !== null || body.unit == null, {
    error: UNIT_WITHOUT_QUANTITY,
  });

/** The body of `POST /pantry/:id/finish`: whether the product goes back to « Courses ». */
export const pantryFinishRequestSchema = z.object({ restock: z.boolean().optional() });

/**
 * The answer of `POST /pantry/:id/finish`: with `restock`, the list « Courses » and whether the
 * product was a new item (`added`) or joined one still to do (`merged`); `null` without it.
 */
export const pantryFinishResponseSchema = z.object({
  shopping: z.object({ listId: z.uuid(), action: z.enum(['added', 'merged']) }).nullable(),
});

/**
 * The body of `POST /pantry/use`: the products used, each with the quantity gone and its unit (the
 * `take` of `pantryUse`), or a quantity `null` for all of it; 1 to `MAX_RECIPE_INGREDIENTS`, as many as a recipe has ingredients.
 */
export const pantryUseRequestSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.uuid(),
        quantity: pantryQuantitySchema.nullable(),
        unit: pantryUnitSchema.nullable(),
      }),
    )
    .min(1)
    .max(MAX_RECIPE_INGREDIENTS),
});

/**
 * The answer of `POST /pantry/use`: how many products went, how many have less, and how many were
 * left untouched — no longer there, or their quantity in a unit that does not go with the one sent.
 */
export const pantryUseResponseSchema = z.object({
  removed: z.int().min(0),
  updated: z.int().min(0),
  missing: z.int().min(0),
});

/**
 * What a check of an item of « Courses » did to the stock (#617): the product `added`, or the
 * amount taken back by an uncheck (`removed`), with the place of the product.
 */
export const pantryCheckEffectSchema = z.object({
  action: z.enum(['added', 'removed']),
  name: pantryNameSchema,
  place: pantryPlaceSchema,
  quantity: pantryQuantitySchema.nullable(),
  unit: pantryUnitSchema.nullable(),
});

/**
 * The answer of `PATCH /lists/:id/items/:itemId/checked`: the item, and what its check did to the
 * stock (`pantry`), `null` when nothing — any list but « Courses », an aisle that stays out of the
 * pantry, a staple. An app that reads the item alone (`listItemSchema`) still reads it.
 */
export const listItemCheckedResponseSchema = listItemSchema.safeExtend({
  pantry: pantryCheckEffectSchema.nullable(),
});

export type PantryItem = z.infer<typeof pantryItemSchema>;
export type PantryListResponse = z.infer<typeof pantryListResponseSchema>;
export type PantryAddRequest = z.infer<typeof pantryAddRequestSchema>;
export type PantryAddResponse = z.infer<typeof pantryAddResponseSchema>;
export type PantryUpdateRequest = z.infer<typeof pantryUpdateRequestSchema>;
export type PantryFinishRequest = z.infer<typeof pantryFinishRequestSchema>;
export type PantryFinishResponse = z.infer<typeof pantryFinishResponseSchema>;
export type PantryUseRequest = z.infer<typeof pantryUseRequestSchema>;
export type PantryUseResponse = z.infer<typeof pantryUseResponseSchema>;
export type PantryCheckEffect = z.infer<typeof pantryCheckEffectSchema>;
export type ListItemCheckedResponse = z.infer<typeof listItemCheckedResponseSchema>;

/** The staples beyond those of the shopping (`stapleName`): the sugar and the flour. */
const ALSO_ALWAYS_THERE = ['sucre', 'farine'].map(ingredientNameKey);

/**
 * Whether a product is supposed always there, and so never in the stock: salt, pepper, oil,
 * vinegar, the spices (the staples of the shopping, `stapleName`), the sugar and the flour —
 * whatever the quantity. Never a product of the aisles of the house or of the bathroom.
 */
export function alwaysInStock(name: string): boolean {
  return stapleName(name, ALSO_ALWAYS_THERE);
}

/** The vegetables and fruits kept in the air, out of the fridge, as `ingredientWords` reads them. */
const KEPT_IN_THE_AIR = ['pomme de terre', 'oignon', 'ail', 'échalote', 'banane', 'courge'].map(
  ingredientWords,
);

/** Whether `words` holds `phrase`, its words in a row. */
function holdsPhrase(words: readonly string[], phrase: readonly string[]): boolean {
  for (let start = 0; start + phrase.length <= words.length; start++) {
    if (phrase.every((word, index) => words[start + index] === word)) return true;
  }
  return false;
}

/**
 * The place a product likely goes, from its aisle — the one given, or else the one `guessAisle`
 * reads from its name: anything frozen (the aisle, or « surgelé », « congelé » in the name) in the
 * freezer; the dairy, the butcher's and the fishmonger's in the fridge; the vegetables and fruits
 * in the fridge, but potatoes, onions, garlic, shallots, bananas and squashes in the cupboard;
 * anything else in the cupboard.
 */
export function guessPlace(name: string, aisle?: Aisle | null): PantryPlace {
  const words = ingredientWords(name);
  if (words.some((word) => word.startsWith('surgel') || word.startsWith('congel'))) {
    return 'freezer';
  }
  switch (aisle ?? guessAisle(name)) {
    case 'frozen':
      return 'freezer';
    case 'dairy':
    case 'butcher':
    case 'fish':
      return 'fridge';
    case 'produce':
      return KEPT_IN_THE_AIR.some((phrase) => holdsPhrase(words, phrase)) ? 'pantry' : 'fridge';
    case 'bakery':
    case 'grocery':
    case 'drinks':
    case 'hygiene':
    case 'home':
    case null:
      return 'pantry';
  }
}

/**
 * Whether an item of « Courses » goes to the pantry once checked: anything of an aisle of food,
 * never the bathroom, the house, nor an item without an aisle.
 */
export function goesToPantry(aisle: Aisle | null): boolean {
  return aisle !== null && aisle !== 'hygiene' && aisle !== 'home';
}

/**
 * Two amounts of one product as one, by the rules of the shopping (`addAmounts`): the same unit
 * or none, grams and kilograms, centilitres and litres; two products without a quantity make one
 * without a quantity. `undefined` when they do not go together: the product is then a new line.
 */
export function mergePantryAmount(existing: Amount, added: Amount): Amount | undefined {
  return addAmounts(existing, added);
}

/** The products of the stock a name names, without case, accents nor simple plural. */
function sameName<T extends { name: string }>(items: readonly T[], name: string): T[] {
  const key = ingredientNameKey(name);
  return items.filter((item) => ingredientNameKey(item.name) === key);
}

/**
 * What the stock covers of a need of the shopping: the products of the same name (without case,
 * accents nor simple plural) whose units go together with the need's, added. `covered` when one
 * has no quantity, when the need has none, or when they hold enough; otherwise what is left to buy
 * (`toBuy`), in the unit of the need. `null` when no product goes with the need.
 */
export function pantryCover(
  need: Amount & { name: string },
  items: readonly Pick<PantryItem, 'name' | 'quantity' | 'unit'>[],
): PantryCover | null {
  const named = sameName(items, need.name);
  const loose = named.find((item) => item.quantity === null);
  if (loose !== undefined) return { covered: true, have: { quantity: null, unit: null } };
  const fitting = named.filter(
    (item) => need.quantity === null || subtractAmounts(need, item) !== undefined,
  );
  const [first, ...others] = fitting;
  if (first === undefined) return null;
  let have: Amount = { quantity: first.quantity, unit: first.unit };
  for (const item of others) have = addAmounts(have, item) ?? have;
  if (need.quantity === null) return { covered: true, have };
  const toBuy = subtractAmounts(need, have);
  if (toBuy?.quantity == null || toBuy.quantity <= 0) return { covered: true, have };
  return { covered: false, have, toBuy };
}

/** A product of the stock a recipe takes (`pantryUse`). */
export interface PantryUse {
  itemId: string;
  name: string;
  place: PantryPlace;
  /**
   * The amount taken, in the unit of the product; `null` when the product or the ingredient has no
   * quantity.
   */
  take: Amount | null;
  /** Whether all of the product goes. */
  all: boolean;
}

/** A quantity to the thousandth, as the sums of the shopping are. */
function thousandth(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** The products by their date, the nearest first, those without a date last. */
function byDate<T extends { expiresOn: string | null }>(a: T, b: T): number {
  if (a.expiresOn === b.expiresOn) return 0;
  if (a.expiresOn === null) return 1;
  if (b.expiresOn === null) return -1;
  return a.expiresOn.localeCompare(b.expiresOn);
}

/**
 * The products of the stock the ingredients of a recipe take, the ingredients already for the
 * servings cooked: for each, the products of the same name, the nearest date first, whose units go
 * with its own — as much as it asks, in the unit of each product, until it has all (`all` says the
 * whole product goes). A product or an ingredient without a quantity gives the product with `take`
 * `null`: how much went, nobody knows. Each product once, the ingredients of the same name added;
 * in the order of the ingredients. Nothing for an ingredient the stock does not hold.
 */
export function pantryUse(
  ingredients: readonly Pick<RecipeIngredient, 'quantity' | 'unit' | 'name'>[],
  items: readonly PantryItem[],
): PantryUse[] {
  const uses = new Map<string, PantryUse>();
  // What is still there of each product with a quantity, as the ingredients take it.
  const left = new Map<string, number>();
  const use = (item: PantryItem, take: Amount | null, all: boolean): void => {
    uses.set(item.id, { itemId: item.id, name: item.name, place: item.place, take, all });
  };
  for (const ingredient of ingredients) {
    let wanted: Amount = { quantity: ingredient.quantity, unit: ingredient.unit };
    for (const item of sameName(items, ingredient.name).sort(byDate)) {
      const known = uses.get(item.id);
      if (item.quantity === null || wanted.quantity === null) {
        // How much goes, nobody knows: the product is named, without an amount.
        if (known === undefined) use(item, null, false);
        break;
      }
      // Named already without an amount: it stays so.
      if (known?.take === null) continue;
      const asked = amountIn(wanted, item.unit);
      const there = left.get(item.id) ?? item.quantity;
      if (asked === undefined || there <= 0) continue;
      // What the product holds beyond what the ingredient asks, in its own unit: not rounded while
      // it is counted (three thirds leave nothing), to the thousandth once it is told.
      const beyond = there - asked;
      const gone = thousandth(beyond) <= 0;
      const rest = gone ? 0 : beyond;
      left.set(item.id, rest);
      // All that the ingredients took of it so far.
      use(item, { quantity: thousandth(item.quantity - rest), unit: item.unit }, gone);
      if (!gone || thousandth(beyond) === 0) break;
      // Still some to find elsewhere: what this product lacked, in its own unit.
      wanted = { quantity: -beyond, unit: item.unit };
    }
  }
  return [...uses.values()];
}

/**
 * The products past or expiring up to `today` plus `PANTRY_SOON_DAYS` (« À finir vite »), the
 * nearest date first, then by name; `limit` at most.
 */
export function expiringSoon<T extends { name: string; expiresOn: string | null }>(
  items: readonly T[],
  today: string,
  limit = PANTRY_SOON_LIMIT,
): T[] {
  const last = addDays(today, PANTRY_SOON_DAYS);
  return items
    .filter((item) => item.expiresOn !== null && item.expiresOn <= last)
    .sort((a, b) => byDate(a, b) || a.name.localeCompare(b.name, 'fr'))
    .slice(0, limit);
}

/** The pill of a date: « dépassé », « aujourd’hui », « demain », « dans N j ». */
export function dueLabel(expiresOn: string, today: string): string {
  const days = daysBetween(today, expiresOn);
  if (days < 0) return 'dépassé';
  if (days === 0) return 'aujourd’hui';
  if (days === 1) return 'demain';
  return `dans ${String(days)} j`;
}

/** A unit as the stock writes it: as the recipes write it back (« grammes » is « g »), else cleaned. */
export function pantryUnit(unit: string | null): string | null {
  if (unit === null) return null;
  return canonicalUnit(unit) ?? cleanLine(unit);
}
