import { instantOfDayTime, type CalendarRepeat } from '@murphy/shared';

import { MONTHS } from '../greetings/dates.js';
import { instantOfStamp, recurrenceText, stampOf } from './calendarCard.js';

/**
 * A new event that repeats (issue #313): the model and the panel « Modifier » give plain
 * settings — a frequency, an interval, the days of a weekly one, an end —, and the server alone
 * writes the RFC 5545 rule Google reads from them, never the model. The same settings give the
 * line of the card (« Chaque semaine, le lundi · sans fin ») and the first occurrences the
 * overlaps are looked for on. Everything is read on the wall times of the zone the tools follow:
 * an occurrence keeps the hour of the first one across a change of clock, as Google does.
 */

const DAY_MS = 86_400_000;

/** The days of the week as a rule names them, by `Date.getUTCDay()`: `0` is Sunday. */
const RULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

const RULE_FREQUENCIES = {
  daily: 'DAILY',
  weekly: 'WEEKLY',
  monthly: 'MONTHLY',
  yearly: 'YEARLY',
} as const;

/** How far the first occurrences are looked for: a 29th of February every 99 years stays bounded. */
const MAX_RANKS = 400;

/** The settings that do not go together, each one a refusal with its own words. */
export type RepeatProblem =
  'weekdays' | 'untilAndCount' | 'untilBeforeStart' | 'startDay' | 'longerThanGap';

/** The day of the week of a day, `0` for Sunday. */
function weekdayOf(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

/** The days from Monday of the week a day of the week stands at: Monday `0`, Sunday `6`. */
function fromMonday(weekday: number): number {
  return (weekday + 6) % 7;
}

/** A day carried by a number of days. */
function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The days from one day to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS);
}

/** How many days a month has, the 29th of February on leap years. */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The days of a weekly repetition, each once, from Monday on: the day of the start without any. */
function weekdaysOf(repeat: CalendarRepeat, startDay: string): number[] {
  const days = new Set(repeat.weekdays ?? [weekdayOf(startDay)]);
  return [...days].sort((left, right) => fromMonday(left) - fromMonday(right));
}

/** The parts of the rule that say how it repeats, its end left apart. */
function repeatParts(repeat: CalendarRepeat, start: string): string[] {
  const parts: string[] = [`FREQ=${RULE_FREQUENCIES[repeat.frequency]}`];
  const interval = repeat.interval ?? 1;
  if (interval > 1) parts.push(`INTERVAL=${String(interval)}`);
  if (repeat.frequency === 'weekly') {
    // Every N weeks counts the weeks from Monday, as the first occurrences are read here.
    if (interval > 1) parts.push('WKST=MO');
    const days = weekdaysOf(repeat, start.slice(0, 10)).map((day) => RULE_DAYS[day] ?? '');
    parts.push(`BYDAY=${days.join(',')}`);
  }
  if (repeat.frequency === 'monthly') {
    parts.push(`BYMONTHDAY=${String(Number(start.slice(8, 10)))}`);
  }
  return parts;
}

/**
 * The rule Google receives, `RRULE:…`. The end at a day ends that day: for a timed event, the
 * last second of the day in the zone of the event, in UTC as RFC 5545 asks with a zoned start;
 * for an all-day one, the day itself.
 */
export function repeatRule(
  repeat: CalendarRepeat,
  start: string,
  allDay: boolean,
  zone: string,
): string {
  const parts = repeatParts(repeat, start);
  if (repeat.count !== undefined) parts.push(`COUNT=${String(repeat.count)}`);
  if (repeat.until !== undefined) {
    const until = allDay
      ? repeat.until.replaceAll('-', '')
      : new Date(instantOfDayTime(repeat.until, '23:59', zone) + 59_000)
          .toISOString()
          .replace(/[-:]/g, '')
          .replace(/\.\d+/, '');
    parts.push(`UNTIL=${until}`);
  }
  return `RRULE:${parts.join(';')}`;
}

/** A day in French, with its year: « 30 juin 2027 », « 1er juillet 2030 ». */
function frenchDate(day: string): string {
  const date = Number(day.slice(8, 10));
  const month = MONTHS[Number(day.slice(5, 7)) - 1] ?? '';
  return `${date === 1 ? '1er' : String(date)} ${month} ${day.slice(0, 4)}`;
}

/**
 * What the line says of the occurrences the rule skips: a monthly one on the 29th, 30th or 31st
 * leaves out the months without that date, a yearly one on the 29th of February the years that
 * are not leap years — as RFC 5545 reads it, never moved to another day.
 */
function skippedText(repeat: CalendarRepeat, start: string): string {
  const date = Number(start.slice(8, 10));
  if (repeat.frequency === 'monthly' && date > 28) return ' (les mois qui en ont un)';
  if (repeat.frequency === 'yearly' && start.slice(5, 10) === '02-29') {
    return ' (années bissextiles)';
  }
  return '';
}

/**
 * The line of the card: « Chaque semaine, le lundi · sans fin », « Chaque mois, le 14 · 10 fois »,
 * « Chaque mois, le 31 (les mois qui en ont un) · sans fin ».
 */
export function repeatText(repeat: CalendarRepeat, start: string): string {
  const how =
    (recurrenceText([`RRULE:${repeatParts(repeat, start).join(';')}`]) ?? '') +
    skippedText(repeat, start);
  const end =
    repeat.count !== undefined
      ? `${String(repeat.count)} fois`
      : repeat.until !== undefined
        ? `jusqu’au ${frenchDate(repeat.until)}`
        : 'sans fin';
  return `${how} · ${end}`;
}

/** How long the event lasts, in milliseconds of wall time: whole days for an all-day one. */
function lengthOf(start: string, end: string, allDay: boolean): number {
  if (allDay) return (daysBetween(start, end) + 1) * DAY_MS;
  return Date.parse(`${end}:00Z`) - Date.parse(`${start}:00Z`);
}

/**
 * The fewest days between two occurrences: the interval of a daily one, the closest two days
 * of a weekly one (the last one of a week to the first one of the next week it repeats in),
 * the shortest months of a monthly one, the years of a yearly one.
 */
function smallestGap(repeat: CalendarRepeat, startDay: string): number {
  const interval = repeat.interval ?? 1;
  switch (repeat.frequency) {
    case 'daily':
      return interval;
    case 'weekly': {
      const offsets = weekdaysOf(repeat, startDay).map(fromMonday);
      const gaps = offsets.slice(1).map((offset, index) => offset - (offsets[index] ?? 0));
      const wrap = 7 * interval - (offsets.at(-1) ?? 0) + (offsets[0] ?? 0);
      return Math.min(wrap, ...gaps);
    }
    case 'monthly':
      return 28 * interval;
    case 'yearly':
      return 365 * interval;
  }
}

/**
 * What does not go together, `undefined` when everything does: days of the week on a
 * repetition that is not weekly, an end at a day and after a number at once, an end before the
 * start, a weekly start on none of its days (the rule would not bring the first occurrence),
 * and an event longer than the time between two occurrences (they would cover one another).
 */
export function repeatProblem(
  repeat: CalendarRepeat,
  start: string,
  end: string,
  allDay: boolean,
): RepeatProblem | undefined {
  const startDay = start.slice(0, 10);
  if (repeat.weekdays !== undefined && repeat.frequency !== 'weekly') return 'weekdays';
  if (repeat.until !== undefined && repeat.count !== undefined) return 'untilAndCount';
  if (repeat.until !== undefined && repeat.until < startDay) return 'untilBeforeStart';
  if (
    repeat.frequency === 'weekly' &&
    !weekdaysOf(repeat, startDay).includes(weekdayOf(startDay))
  ) {
    return 'startDay';
  }
  if (lengthOf(start, end, allDay) > smallestGap(repeat, startDay) * DAY_MS) {
    return 'longerThanGap';
  }
  return undefined;
}

/** The days a rank of the rule brings, in order: the weeks, the months or the years it counts. */
function daysOfRank(repeat: CalendarRepeat, startDay: string, rank: number): string[] {
  const interval = repeat.interval ?? 1;
  const year = Number(startDay.slice(0, 4));
  const month = Number(startDay.slice(5, 7));
  const date = Number(startDay.slice(8, 10));
  const onDate = (inYear: number, inMonth: number): string[] =>
    date <= daysInMonth(inYear, inMonth)
      ? [
          `${String(inYear).padStart(4, '0')}-${String(inMonth).padStart(2, '0')}-${String(date).padStart(2, '0')}`,
        ]
      : [];
  switch (repeat.frequency) {
    case 'daily':
      return [shiftDay(startDay, rank * interval)];
    case 'weekly': {
      const monday = shiftDay(startDay, -fromMonday(weekdayOf(startDay)));
      return weekdaysOf(repeat, startDay).map((day) =>
        shiftDay(monday, rank * interval * 7 + fromMonday(day)),
      );
    }
    case 'monthly': {
      const index = month - 1 + rank * interval;
      return onDate(year + Math.floor(index / 12), (index % 12) + 1);
    }
    case 'yearly':
      return onDate(year + rank * interval, month);
  }
}

/** The days of the first occurrences, `count` and `until` honored. */
function occurrenceDays(repeat: CalendarRepeat, startDay: string, wanted: number): string[] {
  const limit = Math.min(wanted, repeat.count ?? wanted);
  const days: string[] = [];
  for (let rank = 0; rank < MAX_RANKS; rank += 1) {
    for (const day of daysOfRank(repeat, startDay, rank)) {
      if (day < startDay) continue;
      if (repeat.until !== undefined && day > repeat.until) return days;
      days.push(day);
      if (days.length >= limit) return days;
    }
  }
  // v8 ignore next -- a date the rule never brings back again within its bound.
  return days;
}

/** The stamp an instant reads in `zone`. */
function stampAt(instant: number, zone: string): string {
  return stampOf(new Date(instant).toISOString(), zone) ?? '';
}

/**
 * The first occurrences of a repetition, as stamps of the zone: the hour of the first one kept
 * on every day; an hour the change of clock removes is carried past the gap, the way Google
 * reads its own (02 h 30 reads 03 h 30 that night), the length of the event kept.
 */
export function firstOccurrences(
  repeat: CalendarRepeat,
  event: { start: string; end: string; allDay: boolean },
  zone: string,
  wanted: number,
): { start: string; end: string }[] {
  const startDay = event.start.slice(0, 10);
  const endOffset = daysBetween(startDay, event.end.slice(0, 10));
  return occurrenceDays(repeat, startDay, wanted).map((day) => {
    const endDay = shiftDay(day, endOffset);
    if (event.allDay) return { start: day, end: endDay };
    const startTime = event.start.slice(11, 16);
    const endTime = event.end.slice(11, 16);
    const start = `${day}T${startTime}`;
    const end = `${endDay}T${endTime}`;
    if (instantOfStamp(start, zone) === undefined) {
      const carried = instantOfDayTime(day, startTime, zone);
      const length = lengthOf(event.start, event.end, false);
      return { start: stampAt(carried, zone), end: stampAt(carried + length, zone) };
    }
    if (instantOfStamp(end, zone) === undefined) {
      return { start, end: stampAt(instantOfDayTime(endDay, endTime, zone), zone) };
    }
    return { start, end };
  });
}
