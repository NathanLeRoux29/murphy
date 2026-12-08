import type { CalendarEvent } from '../src/google/calendar.js';

/** The wall-time formatters, one per zone, built once: the expansion calls them thousands of times. */
const wallFormatters = new Map<string, Intl.DateTimeFormat>();

/** The wall time (`2026-01-15T14:30:00`) of an instant in `zone`, the zone honored. */
function zonedWall(instant: Date, zone: string): string {
  let formatter = wallFormatters.get(zone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    wallFormatters.set(zone, formatter);
  }
  const parts = formatter.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return (
    `${part('year')}-${part('month')}-${part('day')}` +
    `T${part('hour')}:${part('minute')}:${part('second')}`
  );
}

/** The offset of `zone` at an instant, in minutes. */
function offsetMinutes(instant: Date, zone: string): number {
  const wall = zonedWall(instant, zone);
  const asUtc = Date.parse(`${wall}Z`);
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/** The instant of a wall time in `zone`, the zone honored; an hour the change of clock removes (02 h 30 the night the clocks move forward) is read after the change, as Google does. */
function instantOfWall(wall: string, zone: string): number {
  const naive = Date.parse(`${wall}Z`);
  if (Number.isNaN(naive)) return Number.NaN;
  const first = naive - offsetMinutes(new Date(naive), zone) * 60_000;
  if (zonedWall(new Date(first), zone) === wall) return first;
  // The wall time does not exist: the change of clock stands between the instant read and the
  // naive one. From the first instant of the new offset, the wall time asked is read, carried
  // by what it stood past the last hour the change kept.
  const offsetAt = (at: number): number => offsetMinutes(new Date(at), zone);
  let low = first;
  let high = naive;
  const before = offsetAt(low);
  while (high - low > 60_000) {
    const middle = Math.round((low + high) / 2 / 60_000) * 60_000;
    if (offsetAt(middle) === before) low = middle;
    else high = middle;
  }
  const asked = Date.parse(`${wall}Z`) - Date.parse(`${wall.slice(0, 10)}T00:00:00Z`);
  const lastWall = zonedWall(new Date(high - 1), zone);
  const gapStart =
    Date.parse(`${lastWall.slice(0, 10)}T${lastWall.slice(11, 19)}Z`) +
    1_000 -
    Date.parse(`${wall.slice(0, 10)}T00:00:00Z`);
  return high + (asked - gapStart);
}

/** The lines of a recurrence, as `key: value` pairs of its `RRULE` line. */
function ruleParts(recurrence: readonly string[]): Map<string, string> {
  const line = recurrence.find((candidate) => /^RRULE:/i.test(candidate)) ?? '';
  const parts = new Map<string, string>();
  for (const piece of line.slice('RRULE:'.length).split(';')) {
    const [key, value] = piece.split('=');
    if (key !== undefined && value !== undefined) parts.set(key.toUpperCase(), value);
  }
  return parts;
}

/** The entries of an EXDATE or an RDATE line: `RDATE;TZID=…:v1,v2` gives its values alone. */
function lineEntries(line: string): string[] {
  const colon = line.indexOf(':');
  return colon === -1
    ? []
    : line
        .slice(colon + 1)
        .split(',')
        .filter((value) => value !== '');
}

/** The instant an entry of an EXDATE or an RDATE stands for: `20270105`, `20270105T140000Z`… */
function instantOfEntry(value: string, zone: string, allDay: boolean): number {
  const day = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  if (!value.includes('T')) return Date.parse(allDay ? day : `${day}T00:00:00Z`);
  const wall = `${day}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15) || '00'}`;
  return value.endsWith('Z') ? Date.parse(`${wall}Z`) : instantOfWall(wall, zone);
}

/** The instant of a start an event carries: its wall time for a timed one, its day otherwise. */
function instantOfStart(start: { date?: string; dateTime?: string }, zone: string): number {
  if (start.date !== undefined) return Date.parse(start.date);
  const given = start.dateTime ?? '';
  return given.endsWith('Z') ? Date.parse(given) : instantOfWall(given.slice(0, 19), zone);
}

/** The day (`YYYY-MM-DD`) an all-day occurrence stands on. */
function dayOf(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10);
}

/** The identifier Google gives an instance: the series' own, and the instant it stands at. */
function instanceId(masterId: string, instant: number): string {
  return `${masterId}_${new Date(instant).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')}`;
}

const WEEKDAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;

/** The days of the week a weekly rule names, as offsets from the Monday of its base week. */
function weekdayOffsets(byday: string): Map<string, number> {
  const offsets = new Map<string, number>();
  for (const code of byday.split(',')) {
    const at = WEEKDAYS.indexOf(code.toUpperCase() as (typeof WEEKDAYS)[number]);
    if (at >= 0) offsets.set(code.toUpperCase(), at);
  }
  return offsets;
}

/** The day shifted of whole days, on the calendar (`2026-03-29` stays `2026-03-29` shifted). */
function shiftedDay(day: string, delta: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const shifted = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) + delta));
  return shifted.toISOString().slice(0, 10);
}

/** The Monday of the week a day stands in. */
function mondayOf(day: string): string {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return shiftedDay(day, -((weekday + 6) % 7));
}

/**
 * The instant an occurrence stands at, from the base one and the rank of the period. The wall
 * time is kept as it stands (Google keeps the hour local when the clocks change): the days move,
 * the hour of the day does not.
 */
function slotInstant(
  base: number,
  allDay: boolean,
  freq: string,
  interval: number,
  rank: number,
  zone: string,
  weekday: number | undefined,
): number {
  if (allDay) {
    const at = new Date(base);
    if (freq === 'DAILY') at.setUTCDate(at.getUTCDate() + rank * interval);
    else if (freq === 'WEEKLY') {
      if (weekday === undefined) at.setUTCDate(at.getUTCDate() + rank * interval * 7);
      else {
        const day = dayOf(base);
        return Date.parse(`${shiftedDay(mondayOf(day), rank * interval * 7 + weekday)}T00:00:00Z`);
      }
    } else if (freq === 'MONTHLY') at.setUTCMonth(at.getUTCMonth() + rank * interval);
    else if (freq === 'YEARLY') at.setUTCFullYear(at.getUTCFullYear() + rank * interval);
    else return Number.NaN;
    return Date.parse(dayOf(at.getTime()));
  }
  const wall = zonedWall(new Date(base), zone);
  const [day, time] = wall.split('T');
  if (day === undefined || time === undefined) return Number.NaN;
  const at =
    weekday === undefined
      ? `${shiftedDay(day, (freq === 'WEEKLY' ? 7 : freq === 'DAILY' ? 1 : 0) * interval * rank)}T${time}`
      : `${shiftedDay(mondayOf(day), rank * interval * 7 + weekday)}T${time}`;
  if (freq !== 'DAILY' && freq !== 'WEEKLY') {
    // The series' own first occurrence: nothing to move yet, the base stands.
    if (rank === 0) return base;
    const months = (freq === 'MONTHLY' ? interval : freq === 'YEARLY' ? 12 * interval : 0) * rank;
    // A frequency the fake does not know brings no occurrence at all.
    if (months === 0) return Number.NaN;
    const [year, month, date] = at.slice(0, 10).split('-').map(Number);
    const moved = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1 + months, date ?? 1));
    return instantOfWall(`${moved.toISOString().slice(0, 10)}T${time}`, zone);
  }
  return instantOfWall(at, zone);
}

export interface SeriesWindow {
  timeMin?: number | undefined;
  timeMax?: number | undefined;
}

/** How many occurrences an endless series may give before the fake gives up: plenty, bounded. */
const MAX_SLOTS = 2_000;

/**
 * The occurrences a series' rule brings, the way Google expands it: the rule itself (`FREQ`,
 * `INTERVAL`, the `BYDAY` of a weekly series, `COUNT`, `UNTIL`), the occurrences taken out
 * (`EXDATE`), the ones added (`RDATE`, in their `DATE` and `DATE-TIME` forms, with or without
 * `TZID`), and the exceptions of the series — an event of their own, carrying the id of the
 * series and the start the rule gave them, moved or deleted (`cancelled`). The deleted ones
 * only when `showDeleted` says so; two occurrences at the same instant are one, the identifier
 * of an instance coming from its date and time. The window holds on the hour the rule gave
 * each occurrence; an exception whose slot the rule no longer brings is an orphan, left out.
 */
export function expandSeries(
  master: CalendarEvent,
  exceptions: readonly CalendarEvent[],
  window: SeriesWindow,
  showDeleted: boolean,
  zone: string,
): CalendarEvent[] {
  const allDay = master.start.date !== undefined;
  const base = instantOfStart(master.start, zone);
  const end = instantOfStart(master.end, zone);
  const duration = Number.isNaN(end) || Number.isNaN(base) ? 0 : end - base;
  // The end of an occurrence keeps the wall time the series gave it, the way Google does (the
  // hour stays local when the clocks change): the wall time of the end, and the days from the
  // day the series starts on to the day it ends on, applied to the day of each slot.
  const startWall = Number.isNaN(base) ? undefined : zonedWall(new Date(base), zone);
  const endWall = Number.isNaN(end) ? undefined : zonedWall(new Date(end), zone);
  const endDayOffset =
    startWall === undefined || endWall === undefined
      ? 0
      : Math.round(
          (Date.parse(`${endWall.slice(0, 10)}T12:00:00Z`) -
            Date.parse(`${startWall.slice(0, 10)}T12:00:00Z`)) /
            86_400_000,
        );
  const endOfSlot = (slot: number): number =>
    allDay || startWall === undefined || endWall === undefined
      ? slot + duration
      : instantOfWall(
          `${shiftedDay(zonedWall(new Date(slot), zone).slice(0, 10), endDayOffset)}T${endWall.slice(11)}`,
          zone,
        );
  const parts = ruleParts(master.recurrence ?? []);
  const freq = (parts.get('FREQ') ?? '').toUpperCase();
  const intervalRaw = Number(parts.get('INTERVAL') ?? '1');
  const interval = Number.isInteger(intervalRaw) && intervalRaw >= 1 ? intervalRaw : 1;
  const countValue = parts.get('COUNT');
  const count = countValue === undefined ? undefined : Number(countValue);
  const untilValue = parts.get('UNTIL');
  const until = untilValue === undefined ? undefined : instantOfEntry(untilValue, zone, allDay);
  const byday = parts.get('BYDAY');
  const weekdays = byday === undefined ? new Map<string, number>() : weekdayOffsets(byday);
  const weeklyByDay = freq === 'WEEKLY' && weekdays.size > 0 ? [...weekdays.values()] : undefined;

  // The slots the rule brings, in the order of the rule; an endless one is bounded here alone,
  // and a frequency the fake does not know brings none at all.
  const slots: number[] = [];
  const known = freq === 'DAILY' || freq === 'WEEKLY' || freq === 'MONTHLY' || freq === 'YEARLY';
  if (!Number.isNaN(base) && known) {
    for (let rank = 0; slots.length < MAX_SLOTS; rank += 1) {
      const candidates =
        weeklyByDay === undefined
          ? [slotInstant(base, allDay, freq, interval, rank, zone, undefined)]
          : weeklyByDay.map((weekday) =>
              slotInstant(base, allDay, freq, interval, rank, zone, weekday),
            );
      const next = candidates
        .filter((at) => !Number.isNaN(at))
        .filter((at) => at >= base)
        .sort((left, right) => left - right);
      const fresh =
        slots.length === 0
          ? next
          : next.filter((at) => at > (slots.at(-1) ?? Number.NEGATIVE_INFINITY));
      if (fresh.length === 0) break;
      for (const at of fresh) {
        if (count !== undefined && slots.length >= count) break;
        if (until !== undefined && at > until) break;
        slots.push(at);
      }
      if (count !== undefined && slots.length >= count) break;
      if (until !== undefined && fresh.some((at) => at > until)) break;
      const bound = window.timeMax;
      if (bound !== undefined && fresh.every((at) => at > bound)) break;
    }
  }

  // The occurrences taken out, and the ones added, as their lines hold them.
  const excluded = new Set<number>();
  const added: number[] = [];
  for (const line of master.recurrence ?? []) {
    if (/^EXDATE/i.test(line)) {
      for (const value of lineEntries(line)) excluded.add(instantOfEntry(value, zone, allDay));
    }
    if (/^RDATE/i.test(line)) {
      for (const value of lineEntries(line)) {
        const at = instantOfEntry(value, zone, allDay);
        if (!Number.isNaN(at)) added.push(at);
      }
    }
  }

  // The exception of each slot, by the start the rule gave it.
  const byOriginal = new Map<number, CalendarEvent>();
  for (const exception of exceptions) {
    const at = instantOfStart(exception.originalStartTime ?? exception.start, zone);
    if (!Number.isNaN(at)) byOriginal.set(at, exception);
  }

  const kept = new Map<string, CalendarEvent>();
  const push = (slot: number, source: CalendarEvent | undefined): void => {
    const id = instanceId(master.id, slot);
    if (kept.has(id)) return;
    kept.set(id, { ...occurrence(slot, source), id });
  };
  const within = (at: number): boolean =>
    (window.timeMin === undefined || at >= window.timeMin) &&
    (window.timeMax === undefined || at <= window.timeMax);
  const occurrence = (slot: number, source: CalendarEvent | undefined): CalendarEvent => {
    // The zone the series gives its times in, as Google repeats it on each occurrence.
    const zone = master.start.timeZone;
    const timed = { ...(zone === undefined ? {} : { timeZone: zone }) };
    const start = allDay
      ? { date: dayOf(slot) }
      : { dateTime: new Date(slot).toISOString(), ...timed };
    const values =
      source ??
      ({
        etag: master.etag,
        status: 'confirmed',
        ...(master.summary === undefined ? {} : { summary: master.summary }),
        // As Google does, an occurrence holds what the series holds, its place and its
        // description with it.
        ...(master.location === undefined ? {} : { location: master.location }),
        ...(master.description === undefined ? {} : { description: master.description }),
      } as Partial<CalendarEvent>);
    return {
      ...values,
      recurringEventId: master.id,
      originalStartTime: allDay
        ? { date: dayOf(slot) }
        : { dateTime: new Date(slot).toISOString(), ...timed },
      start: source?.start ?? start,
      end:
        source?.end ??
        (allDay
          ? { date: dayOf(slot + duration) }
          : { dateTime: new Date(endOfSlot(slot)).toISOString(), ...timed }),
    } as CalendarEvent;
  };
  for (const slot of [...slots, ...added].sort((left, right) => left - right)) {
    if (!within(slot)) continue;
    if (excluded.has(slot)) continue;
    const exception = byOriginal.get(slot);
    if (exception?.status === 'cancelled' && !showDeleted) continue;
    push(slot, exception);
  }
  return [...kept.values()].sort((left, right) =>
    (left.start.dateTime ?? left.start.date ?? '').localeCompare(
      right.start.dateTime ?? right.start.date ?? '',
    ),
  );
}
