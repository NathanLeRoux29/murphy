import { z } from 'zod';

/** The first and the last day a day of the calendar may name. */
const FIRST_DAY = '1970-01-01';
const LAST_DAY = '2100-12-31';

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * A day of the calendar, `YYYY-MM-DD`: one the calendar holds (not the 30th of February), from
 * 1970 to 2100. The days of the training are read so, in the time zone of the server.
 */
export const calendarDaySchema = z.iso.date().refine((day) => day >= FIRST_DAY && day <= LAST_DAY, {
  error: 'A day before 1970 or after 2100.',
});

/** The instant of midnight UTC of a day `YYYY-MM-DD`, for counting days without any zone. */
function utcMidnight(day: string): number {
  const [year, month, dayOfMonth] = day.split('-').map(Number);
  return Date.UTC(Number(year), Number(month) - 1, Number(dayOfMonth));
}

/** The days a week spans: its first, and six more. */
export const DAYS_IN_A_WEEK = 7;

/** The day `count` days after `day` (before, when negative), as `YYYY-MM-DD`. */
export function addDays(day: string, count: number): string {
  return new Date(utcMidnight(day) + count * DAY_MS).toISOString().slice(0, 10);
}

/** How many days from `from` to `to`: negative when `to` comes first. */
export function daysBetween(from: string, to: string): number {
  return Math.round((utcMidnight(to) - utcMidnight(from)) / DAY_MS);
}

export type CalendarDay = z.infer<typeof calendarDaySchema>;

/** The longest week of a program: a first week from a Friday to the Sunday after. */
export const MAX_PROGRAM_WEEK_DAYS = 10;

/** The day of the week of `day`: `0` is Sunday, as `reviewWeekday` counts it. */
function weekdayOf(day: string): number {
  return new Date(utcMidnight(day)).getUTCDay();
}

/**
 * The last day of the first week of a program starting on `startDay`: the Sunday of the same
 * week, or the Sunday after when it starts on a Friday, a Saturday or a Sunday (8 to 10 days).
 */
function firstWeekLastDay(startDay: string): string {
  const toSunday = (DAYS_IN_A_WEEK - weekdayOf(startDay)) % DAYS_IN_A_WEEK;
  return addDays(startDay, toSunday < 3 ? toSunday + DAYS_IN_A_WEEK : toSunday);
}

/**
 * The days of the week `weekNumber` of a program starting on `startDay`: its first and its last.
 * The weeks run from Monday to Sunday: the first from the start to the Sunday (the Sunday after
 * from a Friday on), each of the others from Monday to Sunday.
 */
export function programWeekDays(
  startDay: string,
  weekNumber: number,
): { first: string; last: string } {
  const firstLast = firstWeekLastDay(startDay);
  if (weekNumber <= 1) return { first: startDay, last: firstLast };
  const first = addDays(firstLast, 1 + (weekNumber - 2) * DAYS_IN_A_WEEK);
  return { first, last: addDays(first, DAYS_IN_A_WEEK - 1) };
}

/** The last day of a program of `weeks` weeks: the Sunday of its last week. */
export function programLastDay(startDay: string, weeks: number): string {
  return programWeekDays(startDay, weeks).last;
}

/** The week of a program `day` falls in: the first before the start, the last after the end. */
export function programWeekOf(startDay: string, weeks: number, day: string): number {
  const firstLast = firstWeekLastDay(startDay);
  if (day <= firstLast) return 1;
  const week = 2 + Math.floor((daysBetween(firstLast, day) - 1) / DAYS_IN_A_WEEK);
  return Math.min(weeks, week);
}

/**
 * The day a session of the week `weekNumber` on `day` is postponed to: the same day of the week,
 * in the week after, which runs from Monday to Sunday — 7 days later, or 14 from the first days
 * of a long first week.
 */
export function postponedDay(startDay: string, weekNumber: number, day: string): string {
  const { first } = programWeekDays(startDay, weekNumber + 1);
  return addDays(first, (weekdayOf(day) + DAYS_IN_A_WEEK - 1) % DAYS_IN_A_WEEK);
}

/**
 * The day of the review of the week `weekNumber`: its last day falling on `reviewWeekday` (`0` is
 * Sunday) — its last day with the review on Sunday. `null` for a short first week that day falls
 * before.
 */
export function programReviewDay(
  startDay: string,
  weekNumber: number,
  reviewWeekday: number,
): string | null {
  const { first, last } = programWeekDays(startDay, weekNumber);
  const day = addDays(last, -((weekdayOf(last) - reviewWeekday + DAYS_IN_A_WEEK) % DAYS_IN_A_WEEK));
  return day >= first ? day : null;
}
