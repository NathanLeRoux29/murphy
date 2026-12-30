import {
  addDays,
  calendarDaySchema,
  DAYS_IN_A_WEEK,
  MEAL_HISTORY_DAYS,
  pantryCover,
  pantryStaple,
  shoppingNeeds,
  weekStart,
  type MealShoppingResponse,
  type Recipe,
} from '@murphy/shared';
import type { Db } from '../db/client.js';
import { localDateTime, serverTimeZone } from '../tools/date.js';

/** Today, in the time zone of the server: the days of the meals are read in it. */
export function mealsToday(db: Db): string {
  return localDateTime(new Date(db.now()), serverTimeZone()).day;
}

/**
 * Whether a slot of `date` may be filled, `today` being what it is: up to the Sunday of next week,
 * as the app shows, and no further back than the history (`MEAL_HISTORY_DAYS`).
 */
export function slotInReach(date: string, today: string): boolean {
  const last = addDays(weekStart(today), 2 * DAYS_IN_A_WEEK - 1);
  return date <= last && date >= addDays(today, -MEAL_HISTORY_DAYS);
}

/** The Monday of the week of `day`; `undefined` when it falls before the first day of the calendar. */
export function mondayOf(day: string): string | undefined {
  const monday = weekStart(day);
  return calendarDaySchema.safeParse(monday).success ? monday : undefined;
}

/**
 * The shopping of the week of `start` (its Monday) from the day `from` on, never before the
 * Monday: the ingredients of its recipe slots added up (`shoppingNeeds`), each with whether it
 * comes unchecked (`pantryStaple`) and what the stock covers of it (`pantryCover`, #617), and how
 * many recipe slots were counted.
 */
export function weekShopping(db: Db, start: string, asked: string): MealShoppingResponse {
  const from = asked < start ? start : asked;
  const { slots } = db.meals.week(start);
  const counted = slots.filter((slot) => slot.recipe !== null && slot.date >= from);
  const recipes = [...new Set(counted.flatMap((slot) => slot.recipe?.id ?? []))]
    .map((id) => db.recipes.get(id))
    .filter((recipe): recipe is Recipe => recipe !== undefined);
  const stock = db.pantry.list();
  const needs = shoppingNeeds(slots, recipes, from).map((need) => ({
    ...need,
    staple: pantryStaple(need),
    stock: pantryCover(need, stock),
  }));
  return { start, from, meals: counted.length, needs };
}
