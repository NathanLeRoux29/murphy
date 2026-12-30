import { addDays, weekStart, type MealSettings, type MealWeek } from '@murphy/shared';
import { SchedulableTriggerInputTypes } from 'expo-notifications';

import { localDateOf } from '../format/greetings';
import { weekRangeWords } from '../format/meals';
import { minutesLabel, servingsLabel } from '../format/recipes';
import type { NotifierDeps } from './notifier';
import { REMINDERS_CHANNEL } from './plan';

/**
 * The notifications of the Cuisine (#602, mockup of the week, section 5), local, on the model of
 * the briefing's (`briefing.ts`), both off at first:
 * - « Je te prépare la semaine ? », at the next day and hour chosen, only when the week after the
 *   one it rings in is empty. Touched, or « Proposer », it opens a new discussion with the request
 *   ready, not sent; « Plus tard » rings it again 3 h later.
 * - « Ce soir : <titre> », at the hour chosen, for each evening to come of the current week and
 *   the next one that holds a recipe. Touched, or « Cuisiner », it opens the cooking mode with the
 *   servings; « Voir la semaine » opens the tab.
 * They are aligned again at each read or change of the week and of the settings: a setting
 * switched off cancels its notifications.
 */

/** The marks of the app's own notifications of the Cuisine, in their data. */
export const MEALS_PREPARE_MARK = 'meals-prepare';
export const MEALS_TONIGHT_MARK = 'meals-tonight';

/** The categories of their buttons (`ensureCategories`). */
export const MEALS_PREPARE_CATEGORY = 'cuisine-semaine';
export const MEALS_TONIGHT_CATEGORY = 'cuisine-soir';

/** « Proposer », « Plus tard », « Cuisiner », « Voir la semaine ». */
export const MEALS_PROPOSE_ACTION = 'meals-propose';
export const MEALS_LATER_ACTION = 'meals-later';
export const MEALS_COOK_ACTION = 'meals-cook';
export const MEALS_WEEK_ACTION = 'meals-week';

/** How long « Plus tard » puts « Je te prépare la semaine ? » off. */
const MEALS_LATER_MS = 3 * 60 * 60_000;

const PREPARE_KEY = 'meals-prepare';
const PREPARE_TITLE = 'Je te prépare la semaine ?';

/** A notification of the Cuisine to schedule: its key, its texts, when, and its data. */
export interface MealNotice {
  identifier: string;
  title: string;
  body: string;
  category: string;
  at: number;
  /**
   * For « Je te prépare la semaine ? »: rings every week on that day and hour of the phone's clock
   * (Expo's weekday, 1 for Sunday), so a change of the hour is followed. Each alignment still
   * schedules it or takes it off by the week it speaks of. Without it, rings once at `at`.
   */
  weekly?: { weekday: number; hour: number; minute: number };
  data: Record<string, string | number | boolean>;
}

/** The instant of an hour `HH:MM` of a day `YYYY-MM-DD`, on the phone's clock. */
function instantOf(day: string, time: string): number {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return new Date(year, month - 1, date, hour, minute).getTime();
}

/** The day of the week of the settings: 1 for Monday to 7 for Sunday. */
function isoWeekday(day: string): number {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const weekday = new Date(year, month - 1, date).getDay();
  return weekday === 0 ? 7 : weekday;
}

/** The weekly ring of « Je te prépare la semaine ? »: the settings' day (1 for Monday) for Expo's. */
function weeklyOf(prepare: MealSettings['prepareWeek']): NonNullable<MealNotice['weekly']> {
  const [hour = 0, minute = 0] = prepare.time.split(':').map(Number);
  return { weekday: (prepare.day % 7) + 1, hour, minute };
}

/** When « Je te prépare la semaine ? » rings next: the day and hour chosen, strictly after `now`. */
export function nextPrepareAt(prepare: MealSettings['prepareWeek'], now: number): number {
  const today = localDateOf(new Date(now));
  const day = addDays(today, (prepare.day - isoWeekday(today) + 7) % 7);
  const at = instantOf(day, prepare.time);
  return at > now ? at : instantOf(addDays(day, 7), prepare.time);
}

/** The week « Je te prépare la semaine ? » speaks of: the one after the week it rings in. */
function preparedWeek(prepare: MealSettings['prepareWeek'], now: number): string {
  return addDays(weekStart(localDateOf(new Date(nextPrepareAt(prepare, now)))), 7);
}

/**
 * The weeks to read to align the notifications (their Mondays): the current one and the next for
 * « Avant de cuisiner », the week « Je te prépare la semaine ? » speaks of and those of the
 * « Plus tard » still scheduled (`laterStarts`), which may speak of a week the next notification
 * no longer does. None when both are off.
 */
export function mealWeeksToRead(
  settings: MealSettings,
  now: number,
  laterStarts: readonly string[] = [],
): string[] {
  const current = weekStart(localDateOf(new Date(now)));
  const starts = [
    ...(settings.beforeCooking.enabled ? [current, addDays(current, 7)] : []),
    ...(settings.prepareWeek.enabled
      ? [preparedWeek(settings.prepareWeek, now), ...laterStarts]
      : []),
  ];
  return [...new Set(starts)];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** The weeks of the « Plus tard » of « Je te prépare la semaine ? » scheduled on the phone. */
export async function laterPrepareStarts(deps: NotifierDeps): Promise<string[]> {
  const starts: string[] = [];
  for (const entry of await deps.notifications.getAllScheduledNotificationsAsync()) {
    const data = mealDataOf(entry.content.data);
    const start = data?.['start'];
    if (data?.['later'] === true && typeof start === 'string' && DAY.test(start)) {
      starts.push(start);
    }
  }
  return starts;
}

/**
 * The notifications wanted, from the settings and the weeks read: « Je te prépare la semaine ? »
 * when the week it speaks of was read and is empty, and « Ce soir : … » for each evening to come,
 * its hour not passed, of the current week and the next one that holds a recipe.
 */
export function mealNotices(
  settings: MealSettings,
  weeks: readonly MealWeek[],
  now: number,
): MealNotice[] {
  const notices: MealNotice[] = [];
  if (settings.prepareWeek.enabled) {
    const at = nextPrepareAt(settings.prepareWeek, now);
    const start = preparedWeek(settings.prepareWeek, now);
    const week = weeks.find((one) => one.start === start);
    if (week?.slots.length === 0) {
      const body = `Rien n’est prévu du ${weekRangeWords(start)}.`;
      notices.push({
        identifier: PREPARE_KEY,
        title: PREPARE_TITLE,
        body,
        category: MEALS_PREPARE_CATEGORY,
        at,
        weekly: weeklyOf(settings.prepareWeek),
        data: { murphy: MEALS_PREPARE_MARK, start, at, title: PREPARE_TITLE, body },
      });
    }
  }
  if (settings.beforeCooking.enabled) {
    const current = weekStart(localDateOf(new Date(now)));
    const shown = weeks.filter(({ start }) => start === current || start === addDays(current, 7));
    for (const slot of shown.flatMap((one) => one.slots)) {
      if (slot.meal !== 'dinner' || slot.recipe === null) continue;
      const at = instantOf(slot.date, settings.beforeCooking.time);
      if (at <= now) continue;
      const servings = slot.recipe.servings + slot.leftoverServings;
      const minutes = slot.recipe.totalMinutes;
      const title = `Ce soir : ${slot.recipe.title}`;
      const body = `${minutes === null ? '' : `${minutesLabel(minutes)}, `}${servingsLabel(servings)}.`;
      notices.push({
        identifier: `meals-tonight:${slot.date}`,
        title,
        body,
        category: MEALS_TONIGHT_CATEGORY,
        at,
        data: {
          murphy: MEALS_TONIGHT_MARK,
          date: slot.date,
          recipeId: slot.recipe.id,
          servings,
          at,
          title,
          body,
        },
      });
    }
  }
  return notices.sort((a, b) => a.at - b.at || a.identifier.localeCompare(b.identifier));
}

/** The data of a scheduled notification, when they are one of the Cuisine's own. */
function mealDataOf(data: unknown): Record<string, unknown> | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy } = data as Record<string, unknown>;
  return murphy === MEALS_PREPARE_MARK || murphy === MEALS_TONIGHT_MARK
    ? (data as Record<string, unknown>)
    : undefined;
}

/** Whether a notification scheduled is the one wanted: same key, same day and hour, same texts. */
function sameNotice(
  identifier: string,
  data: Record<string, unknown>,
  notice: MealNotice,
): boolean {
  return (
    identifier === notice.identifier &&
    Object.entries(notice.data).every(([key, value]) => data[key] === value)
  );
}

async function schedule(deps: NotifierDeps, notice: MealNotice): Promise<void> {
  await deps.notifications.scheduleNotificationAsync({
    identifier: notice.identifier,
    content: {
      title: notice.title,
      body: notice.body,
      data: notice.data,
      categoryIdentifier: notice.category,
    },
    trigger:
      notice.weekly === undefined
        ? { type: SchedulableTriggerInputTypes.DATE, date: notice.at, channelId: REMINDERS_CHANNEL }
        : {
            type: SchedulableTriggerInputTypes.WEEKLY,
            ...notice.weekly,
            channelId: REMINDERS_CHANNEL,
          },
  });
}

/**
 * Aligns the phone on the notifications wanted (`mealNotices`): those already scheduled as they
 * should be stay, the others of the Cuisine leave, the missing ones are scheduled. A « Plus tard »
 * stays while « Préparer la semaine » is on and its week is not known to be filled. The other
 * notifications of the app are never touched.
 */
export async function alignMeals(
  deps: NotifierDeps,
  { settings, weeks, now }: { settings: MealSettings; weeks: readonly MealWeek[]; now: number },
): Promise<void> {
  const notices = mealNotices(settings, weeks, now);
  const standing = new Set<string>();
  for (const entry of await deps.notifications.getAllScheduledNotificationsAsync()) {
    const data = mealDataOf(entry.content.data);
    if (data === undefined) continue;
    if (data['later'] === true) {
      const filled = weeks.some((one) => one.start === data['start'] && one.slots.length > 0);
      if (!settings.prepareWeek.enabled || filled) {
        await deps.notifications.cancelScheduledNotificationAsync(entry.identifier);
      }
      continue;
    }
    const wanted = notices.find((notice) => sameNotice(entry.identifier, data, notice));
    if (wanted === undefined || standing.has(wanted.identifier)) {
      await deps.notifications.cancelScheduledNotificationAsync(entry.identifier);
    } else {
      standing.add(wanted.identifier);
    }
  }
  for (const notice of notices) {
    if (!standing.has(notice.identifier)) await schedule(deps, notice);
  }
}

/**
 * « Plus tard » on « Je te prépare la semaine ? »: the same notification, `MEALS_LATER_MS` later,
 * under its own key, which the next alignment leaves while the week stays empty.
 */
export async function snoozeMealsPrepare(
  deps: NotifierDeps,
  prepare: { start: string; title: string; body: string },
  now: number,
): Promise<void> {
  const at = now + MEALS_LATER_MS;
  await schedule(deps, {
    identifier: `meals-prepare-later:${prepare.start}`,
    title: prepare.title,
    body: prepare.body,
    category: MEALS_PREPARE_CATEGORY,
    at,
    data: {
      murphy: MEALS_PREPARE_MARK,
      start: prepare.start,
      at,
      title: prepare.title,
      body: prepare.body,
      later: true,
    },
  });
}
