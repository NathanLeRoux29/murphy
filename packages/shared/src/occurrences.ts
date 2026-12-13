import type { ReminderRepeat } from './reminders';

/**
 * The computation of the next occurrence of a repeating reminder, pure and in the time zone of
 * the reminder: every instant comes in, every instant goes out, and the only clock is the one the
 * caller passed. The rules, the same for every kind of repetition:
 *
 * - the hour of the day is the one the series was created with, carried by `anchorMinutes` and
 *   read in its time zone; the days move, the hour does not (as Google keeps the hour of a
 *   recurring event), and a report that puts the next ring off does not move it;
 * - an hour the change of clock removes (02:30 the night Paris moves forward) is carried after
 *   the gap, the way Google reads its own: 02:30 reads 03:30 that day;
 * - an hour the change of clock repeats (02:30 the night Paris moves back) takes the first of the
 *   two, still on summer time;
 * - the next occurrence is strictly after `now` when the reminder is late (one ring, never a
 *   catch-up of the missed ones), and strictly after `dueAt` when « Fait » is asked early;
 * - a monthly day the month has no room for (the 31st of February) falls on the last day of the
 *   month.
 */

/** A wall time, as a calendar reads it in a time zone: the month from 1, the hour from 0. */
interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** How far from the estimated instant the offsets of both its sides are read: no change of clock
 * of the modern zones is wider. */
const OFFSET_PROBE_MS = 6 * 60 * 60 * 1_000;

/** The wall formatters, one per zone, built once: a catch-up may call them many times. */
const wallFormatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(zone: string): Intl.DateTimeFormat {
  let formatter = wallFormatters.get(zone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    wallFormatters.set(zone, formatter);
  }
  return formatter;
}

/** The wall time of an instant in `zone`, the zone honored; an unknown zone throws. */
function zonedWall(instant: number, zone: string): Wall {
  const parts = formatterOf(zone).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes): number => {
    /* v8 ignore start -- a valid zone always gives every part back; the guard keeps a damaged
       formatter from reading nonsense as a date. */
    const value = parts.find((candidate) => candidate.type === type)?.value ?? '';
    const parsed = Number(value);
    if (value === '' || Number.isNaN(parsed)) {
      throw new Error(`Heure illisible dans le fuseau ${zone}.`);
    }
    /* v8 ignore stop */
    return parsed;
  };
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
  };
}

/** The offset of `zone` at an instant, in minutes east of UTC. */
function offsetMinutes(instant: number, zone: string): number {
  const wall = zonedWall(instant, zone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  return Math.round((asUtc - instant) / 60_000);
}

function sameWall(left: Wall, right: Wall): boolean {
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day &&
    left.hour === right.hour &&
    left.minute === right.minute
  );
}

/**
 * The instant a wall time stands at in `zone`. An hour that exists twice takes the first of the
 * two; an hour no instant stands at is carried past the change of clock, by the part of the hour
 * that was asked for: 02:30 in a 02:00→03:00 gap reads 03:30.
 */
function wallInstant(wall: Wall, zone: string): number {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const midnight = Date.UTC(wall.year, wall.month - 1, wall.day);
  // The instant is estimated first, with the offset read at the wall time taken as UTC: the
  // estimate stands within a change of clock of the instant, and the offsets of both its sides
  // are read around it, which reads the far zones right as well.
  const estimate = naive - offsetMinutes(naive, zone) * 60_000;
  const before = offsetMinutes(estimate - OFFSET_PROBE_MS, zone);
  const after = offsetMinutes(estimate + OFFSET_PROBE_MS, zone);
  const matches: number[] = [];
  for (const offset of before === after ? [before] : [before, after]) {
    const candidate = naive - offset * 60_000;
    if (sameWall(zonedWall(candidate, zone), wall)) matches.push(candidate);
  }
  if (matches.length > 0) return Math.min(...matches);
  // No instant stands at this wall time: the change of clock jumps over it. The change is found
  // to the minute (the changes of clock of the modern zones fall on a whole minute, and the wall
  // itself reads to the minute), then the wall time asked is carried past it, by what it stood
  // into the gap: 02:30 in a 02:00→03:00 gap reads 03:30.
  let low = estimate - OFFSET_PROBE_MS;
  let high = estimate + OFFSET_PROBE_MS;
  while (high - low > 60_000) {
    const middle = Math.round((low + high) / 2 / 60_000) * 60_000;
    if (offsetMinutes(middle, zone) === before) low = middle;
    else high = middle;
  }
  const firstWall = zonedWall(high, zone);
  /* v8 ignore start -- no zone of the modern database has a change of clock that runs over
     midnight; the guard keeps an exotic one from reading a wrong day. */
  if (
    firstWall.day !== wall.day ||
    firstWall.month !== wall.month ||
    firstWall.year !== wall.year
  ) {
    // The gap runs over midnight: the safest valid instant is the first one past the change.
    return high;
  }
  /* v8 ignore stop */
  const gapEndMs = (firstWall.hour * 60 + firstWall.minute) * 60_000;
  const gapStartMs = gapEndMs - (after - before) * 60_000;
  return high + (naive - midnight - gapStartMs);
}

/** The wall time shifted of whole days, on the calendar (the wall time of day is kept apart). */
function addDays(wall: Wall, days: number): Wall {
  const shifted = new Date(
    Date.UTC(wall.year, wall.month - 1, wall.day + days, wall.hour, wall.minute),
  );
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: wall.hour,
    minute: wall.minute,
  };
}

/** The day of the week of a wall date, as `Date.getDay()` numbers them: 0 is Sunday. */
function weekdayOf(wall: Wall): number {
  return new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay();
}

/** How many days the month of a wall time has, 29th of February included on the leap years. */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export interface OccurrenceInput {
  /** The instant of the current occurrence. */
  dueAt: number;
  /** The instant the next occurrence must be strictly after: `now`, or the done occurrence. */
  now: number;
  /** The local time of day the series rings at, in minutes since midnight, read in `timeZone`:
   * the anchor a report must not move. */
  anchorMinutes: number;
  repeat: ReminderRepeat;
  timeZone: string;
}

/** The local time of day of an instant in `zone`, in minutes since midnight: the anchor a new
 * series carries, and the one a moved instant renews. */
export function minutesOfDay(instant: number, zone: string): number {
  const wall = zonedWall(instant, zone);
  return wall.hour * 60 + wall.minute;
}

/**
 * Whether the wall time of `instant` in `zone` already stands on an occurrence of `repeat`: any
 * day for a daily one, one of the days asked for a weekly one, the day of the month — the last
 * day of the month when it has no room — for a monthly one.
 */
export function onOccurrence(instant: number, repeat: ReminderRepeat, zone: string): boolean {
  const wall = zonedWall(instant, zone);
  switch (repeat.kind) {
    case 'none':
    case 'daily':
      return true;
    case 'weekly':
      return repeat.weekdays.includes(weekdayOf(wall));
    case 'monthly':
      return wall.day === Math.min(repeat.monthDay, daysInMonth(wall.year, wall.month));
  }
}

/**
 * The instant a day (`2026-12-14`) and an `HH:mm` time of day stand at in `zone`: the hour of a
 * reminder the model names in the wall time of the server's zone, before the store ever sees it.
 * The rules are the occurrences': an hour that exists twice takes the first of the two, an hour
 * the change of clock removes is carried past the gap. A day or a time that does not parse, a day
 * the calendar does not hold, or a zone Intl does not know, throws: the reminders tool refuses
 * such a day in its schema first, so that the model reads a refusal rather than a breakdown.
 */
export function instantOfDayTime(day: string, time: string, timeZone: string): number {
  const wallOf = (
    value: string,
    separator: string,
    bounds: readonly [number, number][],
    what: string,
  ): number[] => {
    const parts = value.split(separator).map(Number);
    if (
      parts.length !== bounds.length ||
      bounds.some(([least, most], index) => {
        // `Number` of a part the length check has already ruled out would be NaN, refused.
        const part = Number(parts[index]);
        return !Number.isInteger(part) || part < least || part > most;
      })
    ) {
      throw new Error(`${what} illisible.`);
    }
    return parts;
  };
  // The defaults never fire: `wallOf` has checked that every part is there.
  const [year = Number.NaN, month = Number.NaN, dayOfMonth = Number.NaN] = wallOf(
    day,
    '-',
    [
      [1, 9999],
      [1, 12],
      [1, 31],
    ],
    'Date du rappel',
  );
  const [hour = Number.NaN, minute = Number.NaN] = wallOf(
    time,
    ':',
    [
      [0, 23],
      [0, 59],
    ],
    'Heure du rappel',
  );
  const wall = { year, month, day: dayOfMonth, hour, minute };
  const instant = wallInstant(wall, timeZone);
  // A day no calendar holds (the 30th of February) would read as one of the next month, the
  // arithmetic of `Date.UTC` carrying it: refused, never moved behind the caller's back.
  const read = zonedWall(instant, timeZone);
  if (read.year !== year || read.month !== month || read.day !== dayOfMonth) {
    throw new Error('Date du rappel illisible.');
  }
  return instant;
}

/**
 * The next occurrence of a repeating reminder, strictly after the later of `dueAt` and `now`:
 * after `now` when the reminder is late (one ring, the missed ones are not made up), after
 * `dueAt` when « Fait » comes early. The hour of the day is the series' one, `anchorMinutes`.
 */
export function nextOccurrence({
  dueAt,
  now,
  anchorMinutes,
  repeat,
  timeZone,
}: OccurrenceInput): number {
  if (repeat.kind === 'none') {
    throw new Error('A reminder that does not repeat has no next occurrence.');
  }
  if (!Number.isInteger(anchorMinutes) || anchorMinutes < 0 || anchorMinutes > 24 * 60 - 1) {
    throw new Error('Heure de la série illisible.');
  }
  const reference = Math.max(dueAt, now);
  const ref = zonedWall(reference, timeZone);
  const atSeriesHour = (day: Wall): number =>
    wallInstant(
      { ...day, hour: Math.floor(anchorMinutes / 60), minute: anchorMinutes % 60 },
      timeZone,
    );
  switch (repeat.kind) {
    case 'daily': {
      for (let days = 0; days <= 1; days += 1) {
        const instant = atSeriesHour(addDays(ref, days));
        if (instant > reference) return instant;
      }
      // v8 ignore next -- a daily day always comes back within a day.
      break;
    }
    case 'weekly': {
      for (let days = 0; days < 8; days += 1) {
        const day = addDays(ref, days);
        if (!repeat.weekdays.includes(weekdayOf(day))) continue;
        const instant = atSeriesHour(day);
        if (instant > reference) return instant;
      }
      // v8 ignore next -- a day of the week asked always comes back within seven days.
      break;
    }
    case 'monthly': {
      for (let months = 0; months < 13; months += 1) {
        const month = ref.month + months;
        const year = ref.year + Math.floor((month - 1) / 12);
        const monthOfYear = ((month - 1) % 12) + 1;
        const day = Math.min(repeat.monthDay, daysInMonth(year, monthOfYear));
        const instant = atSeriesHour({ year, month: monthOfYear, day, hour: 0, minute: 0 });
        if (instant > reference) return instant;
      }
      // v8 ignore next -- a day of the month always comes back within thirteen months.
      break;
    }
  }
  // Unreachable: a daily day always comes back, a weekly day within the next seven, a monthly
  // one within the next twelve months. The guard keeps a bad rule from looping forever.
  // v8 ignore next 2 -- the guard itself, for a rule the loops could not satisfy.
  throw new Error('Prochaine occurrence introuvable.');
}
