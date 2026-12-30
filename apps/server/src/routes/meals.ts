import {
  addDays,
  MAX_LIST_ITEMS_PER_LIST,
  MEAL_HAS_LEFTOVERS_REASON,
  MEAL_HISTORY_DAYS,
  mealSettingsSchema,
  mealShoppingAddRequestSchema,
  mealShoppingQuerySchema,
  mealSlotDeleteQuerySchema,
  mealSlotKeySchema,
  mealSlotPatchRequestSchema,
  mealSlotPutRequestSchema,
  mealWeekQuerySchema,
  type MealSettings,
  type MealShoppingAddResponse,
  type MealShoppingResponse,
  type MealSlot,
  type MealSlotKey,
  type MealWeek,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { ListError } from '../db/lists.js';
import {
  INVALID_DAY,
  INVALID_MEAL_SETTINGS,
  INVALID_SERVINGS,
  INVALID_SLOT,
  MealError,
  SLOT_EMPTY,
} from '../db/meals.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import { addShoppingItems } from '../meals/shopping.js';
import {
  mealsToday,
  mondayOf as calendarMonday,
  slotInReach,
  weekShopping,
} from '../meals/week.js';
import { listHttpError } from './lists.js';

interface MealRoutesOptions {
  db: Db;
}

const INVALID_WEEK_DAY = 'Le jour doit être une date AAAA-MM-JJ.';
const OUT_OF_REACH = `Les repas se prévoient jusqu'à la fin de la semaine prochaine, et sur les ${String(MEAL_HISTORY_DAYS)} derniers jours.`;
const INVALID_SHOPPING = `Il faut de 1 à ${String(MAX_LIST_ITEMS_PER_LIST)} ingrédients, chacun avec un nom, une quantité positive ou null, une unité ou null, et un rayon connu ou null.`;

/** A refusal of the week as the HTTP error the app shows. */
function httpError(error: MealError): AppError {
  switch (error.reason) {
    case 'invalid':
      return invalidRequest(error.message);
    case 'recipe_not_found':
    case 'slot_not_found':
      return notFound(error.message);
    case 'has_leftovers':
      return new AppError(409, 'conflict', error.message, MEAL_HAS_LEFTOVERS_REASON);
    case 'no_servings':
    case 'leftovers_too_far':
    case 'leftovers_of_leftovers':
    case 'too_many_servings':
      return conflict(error.message);
  }
}

/** Runs a write of the week or of the lists, its refusal turned into the HTTP error. */
function write<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof MealError) throw httpError(error);
    if (error instanceof ListError) throw listHttpError(error);
    throw error;
  }
}

/**
 * The erasure of the slots older than `MEAL_HISTORY_DAYS` (#598), run at the start of the server:
 * the history Murphy reads to vary the meals goes no further back.
 */
export function purgeOldMeals(db: Db): void {
  db.meals.purge(addDays(mealsToday(db), -MEAL_HISTORY_DAYS));
}

/** The Monday of the week of `day`, refused when it falls before the first day of the calendar. */
function mondayOf(day: string): string {
  const monday = calendarMonday(day);
  if (monday === undefined) throw invalidRequest(INVALID_WEEK_DAY);
  return monday;
}

/** The slot of the route, or the refusal of a day or a meal it cannot read. */
function slotParams(params: unknown): MealSlotKey {
  const parsed = mealSlotKeySchema.safeParse(params);
  if (!parsed.success) throw invalidRequest(INVALID_DAY);
  return parsed.data;
}

/** Whether `withLeftovers=true` is asked. */
function withLeftovers(query: unknown): boolean {
  const parsed = mealSlotDeleteQuerySchema.safeParse(query);
  return parsed.success && parsed.data.withLeftovers === true;
}

/** The week of meals, its leftovers, the shopping it asks, and the settings of the meals. */
export const mealRoutes: FastifyPluginCallback<MealRoutesOptions> = (app, { db }, done) => {
  app.get('/meals/week', (request): MealWeek => {
    const query = mealWeekQuerySchema.safeParse(request.query);
    if (!query.success) throw invalidRequest(INVALID_WEEK_DAY);
    return db.meals.week(mondayOf(query.data.start ?? mealsToday(db)));
  });

  app.put('/meals/slots/:date/:meal', (request): MealSlot => {
    const { date, meal } = slotParams(request.params);
    // Up to the Sunday of next week, as the app shows; no further back than the history.
    if (!slotInReach(date, mealsToday(db))) throw invalidRequest(OUT_OF_REACH);
    const body = mealSlotPutRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_SLOT);
    return write(() =>
      db.meals.put(date, meal, body.data, { withLeftovers: withLeftovers(request.query) }),
    );
  });

  app.patch('/meals/slots/:date/:meal', (request): MealSlot => {
    const { date, meal } = slotParams(request.params);
    const body = mealSlotPatchRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_SERVINGS);
    return write(() => db.meals.setServings(date, meal, body.data.servings));
  });

  app.delete('/meals/slots/:date/:meal', (request, reply) => {
    const { date, meal } = slotParams(request.params);
    if (!write(() => db.meals.clear(date, meal, withLeftovers(request.query)))) {
      throw notFound(SLOT_EMPTY);
    }
    return reply.code(204).send();
  });

  app.get('/meals/shopping', (request): MealShoppingResponse => {
    const query = mealShoppingQuerySchema.safeParse(request.query);
    if (!query.success) throw invalidRequest(INVALID_WEEK_DAY);
    const current = mealsToday(db);
    return weekShopping(db, mondayOf(query.data.start ?? current), query.data.from ?? current);
  });

  app.post('/meals/shopping', (request): MealShoppingAddResponse => {
    const body = mealShoppingAddRequestSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_SHOPPING);
    return write(() => addShoppingItems(db, body.data.items));
  });

  app.get('/meals/settings', (): MealSettings => db.meals.settings());

  app.put('/meals/settings', (request): MealSettings => {
    const body = mealSettingsSchema.safeParse(request.body);
    if (!body.success) throw invalidRequest(INVALID_MEAL_SETTINGS);
    return write(() => db.meals.setSettings(body.data));
  });

  done();
};
