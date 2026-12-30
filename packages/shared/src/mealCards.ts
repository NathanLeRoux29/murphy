import { z } from 'zod';
import { calendarDaySchema, DAYS_IN_A_WEEK } from './days';
import {
  MAX_MEAL_TEXT_LENGTH,
  MEALS,
  mealSchema,
  mealServingsSchema,
  mealSlotKeySchema,
  type MealSlot,
} from './meals';
import { MAX_RECIPE_TITLE_LENGTH, recipeContentSchema } from './recipes';
import { cleanLineSchema } from './text';

/** The most lines a card « Remplir la semaine » holds: the two meals of each day of a week. */
export const MAX_MEAL_PLAN_LINES = DAYS_IN_A_WEEK * MEALS.length;

const servingsSchema = mealServingsSchema;

/** The title a slot shows: a recipe's, or the text of a slot. */
const slotTitleSchema = cleanLineSchema(Math.max(MAX_RECIPE_TITLE_LENGTH, MAX_MEAL_TEXT_LENGTH));

/**
 * A filled slot as a card or a bubble names it: what it holds (`recipe`, `text`, or the
 * `leftovers` of another meal), its title — the recipe's, the text, or the title of the meal the
 * leftovers come from — and, for a recipe or leftovers, its servings. The app words it
 * (« Gratin dauphinois, 4 parts », « Restes du gratin, 2 parts »); a bubble of a change shows the
 * servings that changed (« 2 → 4 parts »).
 */
export const mealSlotShownSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('recipe'), title: slotTitleSchema, servings: servingsSchema }),
  z.object({ kind: z.literal('leftovers'), title: slotTitleSchema, servings: servingsSchema }),
  z.object({ kind: z.literal('text'), title: slotTitleSchema }),
]);

/** A filled slot as a card or a bubble names it (`mealSlotShownSchema`). */
export function mealSlotShown(slot: MealSlot): MealSlotShown {
  if (slot.recipe !== null) {
    return { kind: 'recipe', title: slot.recipe.title, servings: slot.recipe.servings };
  }
  if (slot.leftoversOf !== null) {
    return {
      kind: 'leftovers',
      title: slot.leftoversOf.title,
      servings: slot.leftoversOf.servings,
    };
  }
  return { kind: 'text', title: slot.text ?? '' };
}

/**
 * What a line of « Remplir la semaine » puts in its slot:
 * - `recipe`: a recipe of the notebook, for `servings`;
 * - `newRecipe`: a recipe Murphy proposes (the sparkle), whole for « Voir tout », put in shape as
 *   a recipe of `recipes_save` (origin murphy): kept in the notebook when its line stays checked;
 * - `text`: a meal without recipe (« Resto »);
 * - `leftovers`: the leftovers of another meal — a slot already filled, or another line of the
 *   card — with its title, for `servings` added to that meal.
 */
export const mealPlanContentSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('recipe'),
    recipeId: z.uuid(),
    title: slotTitleSchema,
    /** The preparation and the cooking added, `null` when the recipe gives neither. */
    totalMinutes: z.int().min(0).nullable(),
    servings: servingsSchema,
  }),
  z.object({
    kind: z.literal('newRecipe'),
    recipe: recipeContentSchema,
    servings: servingsSchema,
  }),
  z.object({ kind: z.literal('text'), text: cleanLineSchema(MAX_MEAL_TEXT_LENGTH) }),
  z.object({
    kind: z.literal('leftovers'),
    of: mealSlotKeySchema,
    title: slotTitleSchema,
    servings: servingsSchema,
  }),
]);

/**
 * A line of « Remplir la semaine »: its slot, whether it is checked (all are, at first; the owner
 * unchecks a line to leave its slot as it is), what it puts there, and what the slot holds now,
 * which it replaces (« remplace : … »), `null` for an empty slot.
 */
export const mealPlanLineSchema = z.object({
  date: calendarDaySchema,
  meal: mealSchema,
  checked: z.boolean(),
  content: mealPlanContentSchema,
  replaces: mealSlotShownSchema.nullable(),
});

/**
 * The card « Remplir la semaine du … ? » (`meals_plan`): the Monday of the week, and one line per
 * slot, by day then lunch first. Confirming writes the checked lines, the new recipes kept first,
 * in one transaction; a slot changed since the card is left as it is, and the result names it.
 *
 * To uncheck lines, the app edits the action (`PATCH /actions/:id`) with the arguments it got,
 * `unchecked` set to the slots left out (`[{ date, meal }]`); the card comes back with those lines
 * unchecked. Nothing else of the arguments may change: the card would be refused.
 */
export const mealPlanCardSchema = z.object({
  kind: z.literal('plan'),
  start: calendarDaySchema,
  lines: z.array(mealPlanLineSchema).min(1).max(MAX_MEAL_PLAN_LINES),
});

/**
 * The part of an action's card (`actionProposalSchema`, under `meal`) of Murphy's writes in the
 * week of meals. Its texts may come from Murphy or from a page: the app shows them as plain text,
 * never as markup nor as instructions.
 */
export const mealActionCardSchema = z.discriminatedUnion('kind', [mealPlanCardSchema]);

/**
 * The card of the bubble of Murphy's tool of the week (`meals`), under `meal` of the bubble:
 * - `changed`: one slot Murphy changed directly (`set`, `clear`), with what stood before and what
 *   stands after (`null` for an empty slot), servings included, for the bubble that opens on
 *   before and after: the same recipe for other servings shows « 2 → 4 parts »;
 * - `shopping`: the mark of `meals shopping`: the app shows the button « Faire les courses » under
 *   the reply, which opens the screen of the shopping of the week of `start`, from the day `from`.
 *   `meals` counts the recipe slots counted and `needs` the ingredients to buy: without any, no
 *   button.
 *
 * A reading carries none. Absent from a refusal: the bubble then fails, the reply's text tells the
 * rest.
 */
export const mealToolResultSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('changed'),
    date: calendarDaySchema,
    meal: mealSchema,
    before: mealSlotShownSchema.nullable(),
    after: mealSlotShownSchema.nullable(),
  }),
  z.object({
    action: z.literal('shopping'),
    start: calendarDaySchema,
    from: calendarDaySchema,
    meals: z.int().min(0),
    needs: z.int().min(0),
  }),
]);

export type MealSlotShown = z.infer<typeof mealSlotShownSchema>;
export type MealPlanContent = z.infer<typeof mealPlanContentSchema>;
export type MealPlanLine = z.infer<typeof mealPlanLineSchema>;
export type MealPlanCard = z.infer<typeof mealPlanCardSchema>;
export type MealActionCard = z.infer<typeof mealActionCardSchema>;
export type MealToolResult = z.infer<typeof mealToolResultSchema>;
