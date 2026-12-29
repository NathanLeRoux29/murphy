import {
  calendarDaySchema,
  daysBetween,
  DEFAULT_MEAL_SETTINGS,
  MAX_MEAL_TEXT_LENGTH,
  MAX_RECIPE_SERVINGS,
  MEAL_LEFTOVERS_DAYS,
  mealSchema,
  mealSettingsSchema,
  mealSlotPutRequestSchema,
  MIN_RECIPE_SERVINGS,
  weekDays,
  type Meal,
  type MealSettings,
  type MealSlot,
  type MealSlotPutRequest,
  type MealWeek,
} from '@murphy/shared';
import { and, asc, count, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DrizzleDb } from './client';
import { mealSettings, mealSlots, recipes } from './schema';

/**
 * Why the week refused a write: a slot, servings or settings it does not take (`invalid`), a
 * recipe or a slot that is not there (`recipe_not_found`, `slot_not_found`), a slot whose leftovers
 * would go without being asked (`has_leftovers`), servings on a text (`no_servings`), leftovers
 * from too far (`leftovers_too_far`) or from leftovers (`leftovers_of_leftovers`), or more servings
 * for leftovers than a recipe takes (`too_many_servings`).
 */
export type MealRefusal =
  | 'invalid'
  | 'recipe_not_found'
  | 'slot_not_found'
  | 'has_leftovers'
  | 'no_servings'
  | 'leftovers_too_far'
  | 'leftovers_of_leftovers'
  | 'too_many_servings';

/** A write the week refused, nothing written: its message is French, for the owner. */
export class MealError extends Error {
  constructor(
    readonly reason: MealRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'MealError';
  }
}

export const INVALID_SLOT = `Une case porte une recette du carnet (avec de ${String(MIN_RECIPE_SERVINGS)} à ${String(MAX_RECIPE_SERVINGS)} parts), un texte de 1 à ${String(MAX_MEAL_TEXT_LENGTH)} caractères, ou les restes d'un autre repas.`;
export const INVALID_SERVINGS = `Le nombre de parts doit être un entier de ${String(MIN_RECIPE_SERVINGS)} à ${String(MAX_RECIPE_SERVINGS)}.`;
export const INVALID_DAY =
  'Le jour doit être une date AAAA-MM-JJ, et le repas « lunch » ou « dinner ».';
export const INVALID_MEAL_SETTINGS =
  'Les réglages des repas doivent indiquer, pour chaque rappel, s’il est activé et une heure HH:MM, un jour de 1 (lundi) à 7 (dimanche) pour « préparer la semaine », et un nombre de parts par défaut de 1 à 50.';
const RECIPE_NOT_FOUND = 'Recette introuvable.';
export const SLOT_EMPTY = 'Cette case est vide.';
const ORIGIN_NOT_FOUND = 'Le repas des restes est introuvable.';
const HAS_LEFTOVERS = 'Ce repas a des restes prévus plus tard : confirme pour les retirer aussi.';
const NO_SERVINGS = 'Un repas sans recette n’a pas de parts.';
const LEFTOVERS_TOO_FAR = `Les restes viennent d'un repas des ${String(MEAL_LEFTOVERS_DAYS)} jours d'avant, ou du midi pour le soir du même jour.`;
const LEFTOVERS_OF_LEFTOVERS = 'Des restes ne peuvent pas venir d’autres restes.';
const TOO_MANY_SERVINGS = `Un repas garde au plus ${String(MAX_RECIPE_SERVINGS)} parts pour ses restes.`;

type SlotRow = typeof mealSlots.$inferSelect;

/** The order of the meals of a day, in SQL: lunch first. */
const MEAL_ORDER = sql`CASE ${mealSlots.meal} WHEN 'lunch' THEN 0 ELSE 1 END`;

function iso(timestamp: number): string {
  return new Date(timestamp).toISOString();
}

/** `value` parsed by `schema`, or a refusal with `message`. */
function checked<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new MealError('invalid', message);
  return parsed.data;
}

const slotKeySchema = z.object({ date: calendarDaySchema, meal: mealSchema });
const servingsSchema = z.int().min(MIN_RECIPE_SERVINGS).max(MAX_RECIPE_SERVINGS);

/** Whether a slot on `date`, `meal` may hold leftovers of `origin`: 1 to 3 days after, or its dinner. */
function leftoversInReach(origin: SlotRow, date: string, meal: Meal): boolean {
  const days = daysBetween(origin.date, date);
  if (days === 0) return origin.meal === 'lunch' && meal === 'dinner';
  return days >= 1 && days <= MEAL_LEFTOVERS_DAYS;
}

export interface MealStore {
  /** The week of `start` (its Monday): its filled slots by day, lunch first. */
  week(start: string): MealWeek;
  /** The filled slots from `first` to `last`, both included, by day, lunch first. */
  between(first: string, last: string): MealSlot[];
  /** A slot; `undefined` when it is empty. */
  slot(date: string, meal: Meal): MealSlot | undefined;
  /**
   * Fills or replaces a slot: a recipe of the notebook, a text, or the leftovers of another slot,
   * whose servings are added to the `leftoverServings` of the slot they come from (a recipe alone).
   * Without servings, those by default. A slot replaced takes its leftovers with it, and so is
   * refused while it has some, unless `withLeftovers`; replaced leftovers give their servings back.
   */
  put(
    date: string,
    meal: Meal,
    content: MealSlotPutRequest,
    options?: { withLeftovers?: boolean },
  ): MealSlot;
  /** Changes the servings of a recipe or of leftovers, those of the slot they come from with them. */
  setServings(date: string, meal: Meal, servings: number): MealSlot;
  /**
   * Empties a slot: `false` when it was empty. A slot with leftovers is refused unless
   * `withLeftovers`, which removes them with it; leftovers give their servings back.
   */
  clear(date: string, meal: Meal, withLeftovers: boolean): boolean;
  /** Erases the slots before the day `before`: how many went. */
  purge(before: string): number;
  /** The settings of the meals; those by default before any is written. */
  settings(): MealSettings;
  /** The settings written whole, checked by the shared schema. */
  setSettings(settings: MealSettings): MealSettings;
}

/**
 * `afterErase` runs once text has left the base (a slot emptied, replaced or purged), outside any
 * transaction: it takes the text out of the write-ahead log too.
 */
export function createMealStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): MealStore {
  function findRow(date: string, meal: Meal): SlotRow | undefined {
    return db
      .select()
      .from(mealSlots)
      .where(and(eq(mealSlots.date, date), eq(mealSlots.meal, meal)))
      .get();
  }

  function rowById(id: string): SlotRow | undefined {
    return db.select().from(mealSlots).where(eq(mealSlots.id, id)).get();
  }

  function requireRow(date: string, meal: Meal): SlotRow {
    const row = findRow(date, meal);
    if (row === undefined) throw new MealError('slot_not_found', SLOT_EMPTY);
    return row;
  }

  function leftoversCount(id: string): number {
    return (
      db.select({ total: count() }).from(mealSlots).where(eq(mealSlots.leftoversOf, id)).get()
        ?.total ?? 0
    );
  }

  /** Adds `delta` servings to the leftovers of the slot `id`, a recipe; refused beyond the ceiling. */
  function moveLeftoverServings(id: string, delta: number): void {
    const origin = rowById(id);
    if (origin?.recipeId == null || delta === 0) return;
    const total = Math.max(origin.leftoverServings + delta, 0);
    if (total > MAX_RECIPE_SERVINGS) throw new MealError('too_many_servings', TOO_MANY_SERVINGS);
    db.update(mealSlots)
      .set({ leftoverServings: total, updatedAt: now() })
      .where(eq(mealSlots.id, id))
      .run();
  }

  /** Removes a slot, its leftovers with it (cascade); leftovers give their servings back. */
  function removeRow(row: SlotRow): void {
    if (row.leftoversOf !== null) moveLeftoverServings(row.leftoversOf, -(row.servings ?? 0));
    db.delete(mealSlots).where(eq(mealSlots.id, row.id)).run();
  }

  function toSlots(rows: readonly SlotRow[]): MealSlot[] {
    const originIds = rows.flatMap((row) => (row.leftoversOf === null ? [] : [row.leftoversOf]));
    const origins = new Map(
      (originIds.length === 0
        ? []
        : db.select().from(mealSlots).where(inArray(mealSlots.id, originIds)).all()
      ).map((row) => [row.id, row]),
    );
    const recipeIds = [...rows, ...origins.values()].flatMap((row) =>
      row.recipeId === null ? [] : [row.recipeId],
    );
    const recipeRows = new Map(
      (recipeIds.length === 0
        ? []
        : db.select().from(recipes).where(inArray(recipes.id, recipeIds)).all()
      ).map((row) => [row.id, row]),
    );
    const titleOf = (row: SlotRow): string =>
      row.text ?? (row.recipeId === null ? '' : (recipeRows.get(row.recipeId)?.title ?? ''));
    return rows.map((row) => {
      const recipe = row.recipeId === null ? undefined : recipeRows.get(row.recipeId);
      const origin = row.leftoversOf === null ? undefined : origins.get(row.leftoversOf);
      const servings = row.servings ?? MIN_RECIPE_SERVINGS;
      return {
        id: row.id,
        date: row.date,
        meal: row.meal as Meal,
        recipe:
          recipe === undefined
            ? null
            : {
                id: recipe.id,
                title: recipe.title,
                totalMinutes:
                  recipe.prepMinutes === null && recipe.cookMinutes === null
                    ? null
                    : (recipe.prepMinutes ?? 0) + (recipe.cookMinutes ?? 0),
                hasPhoto: recipe.photo !== null,
                servings,
              },
        text: row.text,
        leftoversOf:
          origin === undefined
            ? null
            : {
                slotId: origin.id,
                date: origin.date,
                meal: origin.meal as Meal,
                title: titleOf(origin),
                servings,
              },
        leftoverServings: row.leftoverServings,
        createdAt: iso(row.createdAt),
        updatedAt: iso(row.updatedAt),
      };
    });
  }

  function between(first: string, last: string): MealSlot[] {
    return toSlots(
      db
        .select()
        .from(mealSlots)
        .where(and(gte(mealSlots.date, first), lte(mealSlots.date, last)))
        .orderBy(asc(mealSlots.date), asc(MEAL_ORDER))
        .all(),
    );
  }

  function slotOf(row: SlotRow): MealSlot {
    const [slot] = toSlots([row]);
    if (slot === undefined) throw new Error('A slot read is always given back.');
    return slot;
  }

  function readSettings(): MealSettings {
    const row = db.select().from(mealSettings).where(eq(mealSettings.id, 1)).get();
    if (row === undefined) return DEFAULT_MEAL_SETTINGS;
    return {
      prepareWeek: {
        enabled: row.prepareWeekEnabled,
        day: row.prepareWeekDay,
        time: row.prepareWeekTime,
      },
      beforeCooking: { enabled: row.beforeCookingEnabled, time: row.beforeCookingTime },
      defaultServings: row.defaultServings,
    };
  }

  return {
    week(start) {
      const days = weekDays(start);
      return { start, slots: between(days[0] ?? start, days.at(-1) ?? start) };
    },
    between,
    slot(date, meal) {
      const row = findRow(date, meal);
      return row === undefined ? undefined : slotOf(row);
    },
    put(date, meal, content, options = {}) {
      const key = checked(slotKeySchema, { date, meal }, INVALID_DAY);
      const body = checked(mealSlotPutRequestSchema, content, INVALID_SLOT);
      const written = db.transaction(() => {
        const existing = findRow(key.date, key.meal);
        const replaced = existing !== undefined;
        if (existing !== undefined) {
          if (options.withLeftovers !== true && leftoversCount(existing.id) > 0) {
            throw new MealError('has_leftovers', HAS_LEFTOVERS);
          }
          removeRow(existing);
        }
        const defaultServings = readSettings().defaultServings;
        const timestamp = now();
        const base = {
          id: newId(),
          date: key.date,
          meal: key.meal,
          recipeId: null,
          text: null,
          leftoversOf: null,
          servings: null,
          leftoverServings: 0,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        let row: typeof mealSlots.$inferInsert;
        if ('recipeId' in body) {
          const recipe = db
            .select({ id: recipes.id })
            .from(recipes)
            .where(eq(recipes.id, body.recipeId))
            .get();
          if (recipe === undefined) throw new MealError('recipe_not_found', RECIPE_NOT_FOUND);
          row = { ...base, recipeId: recipe.id, servings: body.servings ?? defaultServings };
        } else if ('text' in body) {
          row = { ...base, text: body.text };
        } else {
          const origin = rowById(body.leftoversOf);
          if (origin === undefined) throw new MealError('slot_not_found', ORIGIN_NOT_FOUND);
          if (origin.leftoversOf !== null) {
            throw new MealError('leftovers_of_leftovers', LEFTOVERS_OF_LEFTOVERS);
          }
          if (!leftoversInReach(origin, key.date, key.meal)) {
            throw new MealError('leftovers_too_far', LEFTOVERS_TOO_FAR);
          }
          const servings = body.servings ?? defaultServings;
          moveLeftoverServings(origin.id, servings);
          row = { ...base, leftoversOf: origin.id, servings };
        }
        return { row: db.insert(mealSlots).values(row).returning().get(), replaced };
      });
      // A text replaced left the base.
      if (written.replaced) afterErase();
      return slotOf(written.row);
    },
    setServings(date, meal, servings) {
      const key = checked(slotKeySchema, { date, meal }, INVALID_DAY);
      const count = checked(servingsSchema, servings, INVALID_SERVINGS);
      const row = db.transaction(() => {
        const existing = requireRow(key.date, key.meal);
        if (existing.text !== null) throw new MealError('no_servings', NO_SERVINGS);
        if (existing.leftoversOf !== null) {
          moveLeftoverServings(existing.leftoversOf, count - (existing.servings ?? 0));
        }
        db.update(mealSlots)
          .set({ servings: count, updatedAt: now() })
          .where(eq(mealSlots.id, existing.id))
          .run();
        return requireRow(key.date, key.meal);
      });
      return slotOf(row);
    },
    clear(date, meal, withLeftovers) {
      const key = checked(slotKeySchema, { date, meal }, INVALID_DAY);
      const removed = db.transaction(() => {
        const existing = findRow(key.date, key.meal);
        if (existing === undefined) return false;
        if (!withLeftovers && leftoversCount(existing.id) > 0) {
          throw new MealError('has_leftovers', HAS_LEFTOVERS);
        }
        removeRow(existing);
        return true;
      });
      if (removed) afterErase();
      return removed;
    },
    purge(before) {
      const removed = db.delete(mealSlots).where(lt(mealSlots.date, before)).run().changes;
      if (removed > 0) afterErase();
      return removed;
    },
    settings: readSettings,
    setSettings(settings) {
      const valid = checked(mealSettingsSchema, settings, INVALID_MEAL_SETTINGS);
      const columns = {
        prepareWeekEnabled: valid.prepareWeek.enabled,
        prepareWeekDay: valid.prepareWeek.day,
        prepareWeekTime: valid.prepareWeek.time,
        beforeCookingEnabled: valid.beforeCooking.enabled,
        beforeCookingTime: valid.beforeCooking.time,
        defaultServings: valid.defaultServings,
      };
      db.insert(mealSettings)
        .values({ id: 1, ...columns })
        .onConflictDoUpdate({ target: mealSettings.id, set: columns })
        .run();
      return readSettings();
    },
  };
}
