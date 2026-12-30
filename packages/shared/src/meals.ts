import { z } from 'zod';
import { addDays, calendarDaySchema, daysBetween, DAYS_IN_A_WEEK } from './days';
import { recipeSearchKey } from './recipeText';
import {
  MAX_RECIPE_SERVINGS,
  MAX_RECIPE_TITLE_LENGTH,
  MIN_RECIPE_SERVINGS,
  type Recipe,
} from './recipes';
import { timeOfDaySchema } from './reminders';
import { cleanLine, cleanLineSchema, shortenedLine } from './text';

/** The meals of a day, in their order: two slots a day, each filled or not. */
export const MEALS = ['lunch', 'dinner'] as const;

export const mealSchema = z.enum(MEALS);

export type Meal = z.infer<typeof mealSchema>;

/** The meals as the app shows them. */
export const MEAL_LABELS: Readonly<Record<Meal, string>> = { lunch: 'Midi', dinner: 'Soir' };

/** The longest text of a slot without a recipe (« Resto », « Pizza maison »), in code points. */
export const MAX_MEAL_TEXT_LENGTH = 120;

/** Leftovers come from a meal of the same day or of the 3 days before, never from further. */
export const MEAL_LEFTOVERS_DAYS = 3;

/** The slots older than this, in days, are erased at the start of the server. */
export const MEAL_HISTORY_DAYS = 400;

/** The servings of a slot, as those of a recipe. */
export const mealServingsSchema = z.int().min(MIN_RECIPE_SERVINGS).max(MAX_RECIPE_SERVINGS);
const servingsSchema = mealServingsSchema;

/** A slot of the week, by its day and its meal: the one a route names (`/meals/slots/:date/:meal`). */
export const mealSlotKeySchema = z.object({ date: calendarDaySchema, meal: mealSchema });

/**
 * Whether a slot on `date`, `meal` may hold leftovers of a meal of `origin`: 1 to
 * `MEAL_LEFTOVERS_DAYS` days after it, or its dinner for a lunch.
 */
export function leftoversInReach(
  origin: { date: string; meal: Meal },
  date: string,
  meal: Meal,
): boolean {
  const days = daysBetween(origin.date, date);
  if (days === 0) return origin.meal === 'lunch' && meal === 'dinner';
  return days >= 1 && days <= MEAL_LEFTOVERS_DAYS;
}

/** The longest title a slot shows: a recipe's, or the text of a slot. */
const slotTitleSchema = cleanLineSchema(Math.max(MAX_RECIPE_TITLE_LENGTH, MAX_MEAL_TEXT_LENGTH));

/** The day of the week of `day`: `0` is Monday, `6` Sunday. */
function mondayIndex(day: string): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % DAYS_IN_A_WEEK;
}

/** The Monday of the week of `day` (`YYYY-MM-DD`): the weeks of the meals run Monday to Sunday. */
export function weekStart(day: string): string {
  return addDays(day, -mondayIndex(day));
}

/** The seven days of the week beginning on `start`, in order. */
export function weekDays(start: string): string[] {
  return Array.from({ length: DAYS_IN_A_WEEK }, (_, index) => addDays(start, index));
}

/** The recipe of a slot: enough for its line, and the servings it is cooked for in that slot. */
export const mealSlotRecipeSchema = z.object({
  id: z.uuid(),
  title: slotTitleSchema,
  /** The preparation and the cooking added, `null` when the recipe gives neither. */
  totalMinutes: z.int().min(0).nullable(),
  hasPhoto: z.boolean(),
  servings: servingsSchema,
});

/** The meal leftovers come from, and the servings of it they make. */
export const mealSlotLeftoversSchema = z.object({
  slotId: z.uuid(),
  date: calendarDaySchema,
  meal: mealSchema,
  /** The title of its recipe, or its text. */
  title: slotTitleSchema,
  servings: servingsSchema,
});

// The dates are UTC with a `Z` suffix only (what `Date.toISOString()` produces); offsets are rejected.
/**
 * A filled slot of the week: a recipe of the notebook, a text, or the leftovers of another slot —
 * exactly one of them. `leftoverServings` counts the servings kept for leftovers, on a recipe
 * alone: they are cooked with it, and bought with it.
 */
export const mealSlotSchema = z
  .object({
    id: z.uuid(),
    date: calendarDaySchema,
    meal: mealSchema,
    recipe: mealSlotRecipeSchema.nullable(),
    text: slotTitleSchema.nullable(),
    leftoversOf: mealSlotLeftoversSchema.nullable(),
    leftoverServings: z.int().min(0).max(MAX_RECIPE_SERVINGS),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .refine(
    (slot) =>
      [slot.recipe, slot.text, slot.leftoversOf].filter((part) => part !== null).length === 1,
    { error: 'A slot holds a recipe, a text or leftovers: exactly one.' },
  )
  .refine((slot) => slot.leftoverServings === 0 || slot.recipe !== null, {
    error: 'Only a recipe keeps servings for leftovers.',
  });

/** A week of meals (`GET /meals/week`): its Monday, and its filled slots by day, then lunch first. */
export const mealWeekSchema = z.object({
  start: calendarDaySchema,
  slots: z.array(mealSlotSchema),
});

/** The week asked (`GET /meals/week?start=`): any day of it; the current week without one. */
export const mealWeekQuerySchema = z.object({ start: calendarDaySchema.optional() });

/**
 * The body of `PUT /meals/slots/:date/:meal`: a recipe of the notebook, a text, or the leftovers
 * of another slot. Without servings, a recipe or leftovers get the servings by default
 * (`MealSettings.defaultServings`).
 */
export const mealSlotPutRequestSchema = z.union([
  z.strictObject({ recipeId: z.uuid(), servings: servingsSchema.optional() }),
  z.strictObject({ text: cleanLineSchema(MAX_MEAL_TEXT_LENGTH) }),
  z.strictObject({ leftoversOf: z.uuid(), servings: servingsSchema.optional() }),
]);

/** The body of `PATCH /meals/slots/:date/:meal`: the servings alone. */
export const mealSlotPatchRequestSchema = z.strictObject({ servings: servingsSchema });

const flagSchema = z.enum(['true', 'false']).transform((value) => value === 'true');

/** `DELETE /meals/slots/:date/:meal?withLeftovers=true`: the slot emptied with its leftovers. */
export const mealSlotDeleteQuerySchema = z.object({ withLeftovers: flagSchema.optional() });

/**
 * The `reason` of the `409` refusing to change or empty a slot whose leftovers are planned later,
 * unless `withLeftovers=true` is asked: the app asks to confirm on it, not on the message's words.
 */
export const MEAL_HAS_LEFTOVERS_REASON = 'has_leftovers';

/**
 * The settings of the meals: the notification « Je te prépare la semaine ? » (a day, 1 for Monday
 * to 7 for Sunday, and an hour), the notification before cooking (an hour), and the servings a
 * slot gets by default. Both notifications are off at first.
 */
export const mealSettingsSchema = z.object({
  prepareWeek: z.object({
    enabled: z.boolean(),
    day: z.int().min(1).max(DAYS_IN_A_WEEK),
    time: timeOfDaySchema,
  }),
  beforeCooking: z.object({ enabled: z.boolean(), time: timeOfDaySchema }),
  defaultServings: servingsSchema,
});

export const DEFAULT_MEAL_SETTINGS: MealSettings = {
  prepareWeek: { enabled: false, day: 7, time: '10:00' },
  beforeCooking: { enabled: false, time: '18:30' },
  defaultServings: 2,
};

/** The longest line `advancePrep` gives, in code points. */
const MAX_PREP_LINE_LENGTH = 160;

/**
 * The words, folded, of what is prepared ahead, bounded on both sides: never a part of another word
 * (« romarin », « trempette »), nor a word alone that says something else (« marin », « trempe »).
 */
const AHEAD = [
  /(?<!\p{L})decongel/u,
  /(?<!\p{L})marin(?:er|ez|ades?|ee?s?)(?!\p{L})/u,
  /(?<!\p{L})tremp(?:er|ez|age|es|ees?)(?!\p{L})/u,
  /(?<!\p{L})(?:la veille|une nuit|la nuit)(?!\p{L})/u,
];

function ahead(text: string): boolean {
  const folded = recipeSearchKey(text);
  return AHEAD.some((pattern) => pattern.test(folded));
}

/**
 * What a recipe asks to prepare ahead (« décongeler », « faire mariner », « faire tremper », « la
 * veille », « une nuit »): the ingredients that say it (« pois chiches secs : trempés la
 * veille »), then the steps, then the note, each as it is written, shortened. Nothing is
 * invented: without one of these words, nothing.
 */
export function advancePrep(recipe: Pick<Recipe, 'ingredients' | 'steps' | 'note'>): string[] {
  const lines: string[] = [];
  for (const { name, detail } of recipe.ingredients) {
    const text = detail === null ? name : `${name} : ${detail}`;
    if (ahead(text)) lines.push(text);
  }
  for (const { text } of recipe.steps) {
    if (ahead(text)) lines.push(text);
  }
  for (const line of (recipe.note ?? '').split('\n')) {
    if (ahead(line)) lines.push(line);
  }
  return lines.map((line) => shortenedLine(cleanLine(line), MAX_PREP_LINE_LENGTH));
}

export type MealSlotRecipe = z.infer<typeof mealSlotRecipeSchema>;
export type MealSlotLeftovers = z.infer<typeof mealSlotLeftoversSchema>;
export type MealSlot = z.infer<typeof mealSlotSchema>;
export type MealWeek = z.infer<typeof mealWeekSchema>;
export type MealWeekQuery = z.infer<typeof mealWeekQuerySchema>;
export type MealSlotKey = z.infer<typeof mealSlotKeySchema>;
export type MealSlotPutRequest = z.infer<typeof mealSlotPutRequestSchema>;
export type MealSlotPatchRequest = z.infer<typeof mealSlotPatchRequestSchema>;
export type MealSettings = z.infer<typeof mealSettingsSchema>;
