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

/** The days of the week `weekNumber` of a program starting on `startDay`: its first and its last. */
export function programWeekDays(
  startDay: string,
  weekNumber: number,
): { first: string; last: string } {
  const first = addDays(startDay, (weekNumber - 1) * DAYS_IN_A_WEEK);
  return { first, last: addDays(first, DAYS_IN_A_WEEK - 1) };
}
