import {
  CALENDAR_COLOR_PATTERN,
  type Action,
  type CalendarCard,
  type CalendarCardEvent,
} from '@murphy/shared';

import { calendarDisconnected, dayBounds, offsetAt } from './calendarEvents.js';
import { localDateTime } from './date.js';
import {
  type CalendarClient,
  type CalendarInfo,
  type EventInfo,
  type EventsAnswer,
  primaryTimeZone,
} from '../google/calendar.js';
import { GoogleError } from '../google/http.js';
import { shortened } from '../text.js';
import { ProposalUnavailable } from './proposeAction.js';
import type { ToolResult } from './registry.js';

/** The longest title of an event the model may name, in code points once trimmed. */
export const MAX_EVENT_TITLE_LENGTH = 120;

/** The longest place of an event the model may name, in code points once trimmed. */
export const MAX_EVENT_LOCATION_LENGTH = 200;

/** The longest description Murphy writes in an event, in code points once trimmed. */
export const MAX_EVENT_DESCRIPTION_LENGTH = 2000;

/** The longest period an event may span, from its start to its end included, in days. */
export const MAX_EVENT_DAYS = 31;

/** The overlaps the card shows; the count says how many there were in all. */
const SHOWN_OVERLAPS = 3;

/**
 * One calendar of the snapshot the server took at the proposal: everything the tools need of the
 * owner's calendars while the action waits, so that no request to Google is ever needed again to
 * read a reference, a color or a zone. The Google ids stay there: they never reach the model,
 * and the app only ever reads the references (the arguments the app receives leave them out).
 */
export interface SnapshotEntry {
  ref: string;
  id: string;
  name: string;
  color: string | null;
  primary: boolean;
  writable: boolean;
  timeZone: string | null;
}

/** The snapshot as the arguments of a write tool hold it, under their server key. */
export interface CalendarSnapshot {
  calendars: SnapshotEntry[];
  /** The zone the times of the tools follow: the one of the primary calendar. */
  timeZone: string;
}

/** The name of a calendar as the owner reads it, an address never in it. */
function calendarLabel(name: string, id: string, primary: boolean): string {
  if (name.includes('@') || name === id) return primary ? 'Agenda principal' : 'Agenda partagé';
  return name;
}

/** Builds the snapshot of the owner's calendars, with the zone the tools' times follow. */
export function snapshotOf(
  calendars: readonly CalendarInfo[],
  refs: Map<string, string>,
): CalendarSnapshot {
  const zone = primaryTimeZone(calendars) ?? 'UTC';
  return {
    timeZone: zone,
    calendars: calendars.map((calendar) => ({
      ref: refs.get(calendar.id) ?? '',
      id: calendar.id,
      name: calendarLabel(calendar.name, calendar.id, calendar.primary),
      color:
        calendar.color !== null && CALENDAR_COLOR_PATTERN.test(calendar.color)
          ? calendar.color
          : null,
      primary: calendar.primary,
      writable: calendar.accessRole === 'writer' || calendar.accessRole === 'owner',
      timeZone: calendar.timeZone,
    })),
  };
}

/** The calendar of the snapshot a reference names; `undefined` without. */
export function byRef(
  snapshot: CalendarSnapshot,
  ref: string | undefined,
): SnapshotEntry | undefined {
  if (ref === undefined) return undefined;
  return snapshot.calendars.find((entry) => entry.ref === ref);
}

/** The calendar of the snapshot a Google id names; `undefined` without. */
export function byId(snapshot: CalendarSnapshot, id: string): SnapshotEntry | undefined {
  return snapshot.calendars.find((entry) => entry.id === id);
}

/** The calendar a card shows: its reference, its name, its color when Google gave one, its note. */
export function cardCalendarOf(entry: SnapshotEntry): CalendarCardEvent['calendar'] {
  return {
    ref: entry.ref,
    name: entry.name,
    ...(entry.color === null ? {} : { color: entry.color }),
    primary: entry.primary,
  };
}

/** The calendars the panel « Modifier » may propose, on a creation and an update. */
export function writableCalendarsOf(snapshot: CalendarSnapshot): CalendarCard['writableCalendars'] {
  return snapshot.calendars
    .filter(({ writable }) => writable)
    .map(({ ref, name, color, primary }) => ({
      ref,
      name,
      primary,
      ...(color === null ? {} : { color }),
    }));
}

/** The default calendar of a creation: the primary one, or the first writable one. */
export function defaultWritableOf(snapshot: CalendarSnapshot): SnapshotEntry | undefined {
  return (
    snapshot.calendars.find(({ primary, writable }) => primary && writable) ??
    snapshot.calendars.find(({ writable }) => writable)
  );
}

/**
 * The line a card and a detail cite the overlaps with: « Dentiste (14 h–15 h) et 1 autre ». For
 * an event that repeats, the overlaps fall on several days: each one says its day too.
 */
export function overlapsLine(
  overlaps: NonNullable<CalendarCard['overlaps']>,
  withDays = false,
): string {
  const shown = overlaps.items
    .map(({ title, start, end }) => {
      const day = withDays ? `${frenchDay(start.slice(0, 10))}, ` : '';
      return `${title} (${day}${frenchTime(start)}–${frenchTime(end)})`;
    })
    .join(', ');
  const others = overlaps.count - overlaps.items.length;
  if (others <= 0) return `Chevauche : ${shown}.`;
  return `Chevauche : ${shown} et ${String(others)} autre${others > 1 ? 's' : ''}.`;
}

/** The instant of a wall time (`2026-12-08T14:30`) in `zone`; `undefined` when it does not exist. */
export function instantOfStamp(stamp: string, zone: string): number | undefined {
  if (!stamp.includes('T')) return Date.parse(`${stamp}T12:00:00Z`);
  const naive = Date.parse(`${stamp}:00Z`);
  if (Number.isNaN(naive)) return undefined;
  const first = naive - offsetAt(naive, zone);
  const instant = naive - offsetAt(first, zone);
  // An hour that does not exist (the spring change to daylight saving time) does not round-trip.
  const { day, time } = localDateTime(new Date(instant), zone);
  return `${day}T${time}` === stamp ? instant : undefined;
}

/** The instant an event starts or ends at, from the values Google gave; `undefined` without. */
export function instantOfEvent(given: {
  date?: string | undefined;
  dateTime?: string | undefined;
}): number | undefined {
  if (given.date !== undefined) return Date.parse(`${given.date}T12:00:00Z`);
  if (given.dateTime === undefined) return undefined;
  const instant = Date.parse(given.dateTime);
  return Number.isNaN(instant) ? undefined : instant;
}

/** Whether the wall time of `start` and `end` exists in `zone`, and the end comes after the start. */
export function periodOf(
  start: string,
  end: string,
  allDay: boolean,
  zone: string,
): { startInstant: number; endInstant: number } | undefined {
  if (allDay !== (start.includes('T') ? false : true)) return undefined;
  if (allDay !== (end.includes('T') ? false : true)) return undefined;
  const startInstant = instantOfStamp(start, zone);
  const endInstant = instantOfStamp(end, zone);
  if (startInstant === undefined || endInstant === undefined) return undefined;
  // An all-day end is the last day, included: it ends at the first instant of the day after.
  const lasts = allDay ? endInstant + 12 * 3_600_000 : endInstant;
  return lasts > startInstant ? { startInstant, endInstant: lasts } : undefined;
}

/** The number of days an event spans, from its first day to its last one included. */
export function daySpan(startInstant: number, endInstant: number): number {
  const first = new Date(startInstant);
  const last = new Date(endInstant - 1);
  const utcOf = (date: Date): number =>
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.round((utcOf(last) - utcOf(first)) / 86_400_000) + 1;
}

/** The day after `day`. */
export function dayAfter(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) + 1))
    .toISOString()
    .slice(0, 10);
}

/** The day before `day`. */
export function dayBefore(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (date ?? 1) - 1))
    .toISOString()
    .slice(0, 10);
}

/** The times of an instant in `zone`, `2026-12-08T14:30`; `undefined` without an instant. */
export function stampOf(dateTime: string | undefined, zone: string): string | undefined {
  if (dateTime === undefined) return undefined;
  const instant = Date.parse(dateTime);
  if (Number.isNaN(instant)) return undefined;
  const { day, time } = localDateTime(new Date(instant), zone);
  return `${day}T${time}`;
}

/** The window of events a read of the calendars covers, as Google asks its bounds. */
function overlapWindow(
  start: string,
  end: string,
  allDay: boolean,
  zone: string,
): { timeMin: string; timeMax: string } | undefined {
  const period = periodOf(start, end, allDay, zone);
  if (period === undefined) return undefined;
  if (allDay) {
    return {
      timeMin: dayBounds(start, zone),
      timeMax: dayBounds(dayAfter(end), zone),
    };
  }
  return {
    timeMin: new Date(period.startInstant).toISOString(),
    timeMax: new Date(period.endInstant).toISOString(),
  };
}

/**
 * The overlaps of the period of an event, over every calendar of the snapshot: the events that
 * cross it, but for the event itself, its whole series when it repeats, the all-day ones, those
 * marked available (`transparency: transparent`), the cancelled ones and the invitations refused.
 * It never blocks anything: the card and the note cite them, information only.
 */
export async function overlapsOf(
  calendar: CalendarClient,
  snapshot: CalendarSnapshot,
  start: string,
  end: string,
  allDay: boolean,
  zone: string,
  exclude: OverlapExclusion,
  signal: AbortSignal,
): Promise<CalendarCard['overlaps'] | undefined> {
  const { overlaps } = await overlapsOfSlots(
    calendar,
    snapshot,
    [{ start, end }],
    allDay,
    zone,
    exclude,
    signal,
  );
  return overlaps;
}

/** What does not count as an overlap: the event acted on, and its series. */
interface OverlapExclusion {
  calendarId?: string | undefined;
  eventId?: string | undefined;
  seriesId?: string | undefined;
}

/** The overlaps of several slots, and the calendars a read failed in. */
export interface SlotsOverlaps {
  overlaps?: CalendarCard['overlaps'];
  /** The names of the calendars whose events could not be read, each once, in their order. */
  unchecked: string[];
  /**
   * The ids of the events Google holds in the slots, and of their series, cancelled ones apart,
   * overlaps or not: a proposal of the reply whose event stands there already counts by Google.
   */
  standing: ReadonlySet<string>;
}

/**
 * The same, over several slots — the first occurrences of a new event that repeats: the slots
 * one after the other, every calendar of a slot at once — never more reads at the same time
 * than calendars, as for one event —, and an event that crosses two slots counted once. A read
 * that fails (a quota or a refusal, 403, as well as a breakdown) loses its calendar, which is
 * named, never read as empty; every read failed, nothing was read at all: the proposal fails.
 */
export async function overlapsOfSlots(
  calendar: CalendarClient,
  snapshot: CalendarSnapshot,
  slots: readonly { start: string; end: string }[],
  allDay: boolean,
  zone: string,
  exclude: OverlapExclusion,
  signal: AbortSignal,
): Promise<SlotsOverlaps> {
  const reads = slots.flatMap(({ start, end }) => {
    const period = periodOf(start, end, allDay, zone);
    const window = overlapWindow(start, end, allDay, zone);
    return period === undefined || window === undefined ? [] : [{ period, window }];
  });
  const answers: {
    entry: SnapshotEntry;
    period: { startInstant: number; endInstant: number };
    events?: EventsAnswer;
    error?: unknown;
  }[] = [];
  for (const { period, window } of reads) {
    answers.push(
      ...(await Promise.all(
        snapshot.calendars.map(async (entry) => {
          try {
            return {
              entry,
              period,
              events: await calendar.listEvents(entry.id, { ...window, timeZone: zone }, signal),
            };
          } catch (error) {
            return { entry, period, error };
          }
        }),
      )),
    );
    // A read the deadline cut short says nothing of its calendar.
    signal.throwIfAborted();
  }
  const broken = answers.filter(({ error }) => error !== undefined);
  if (answers.length > 0 && broken.length === answers.length) {
    // Every read answered the same: the connection is lost when they all say so.
    throw new GoogleError(
      broken.every(({ error }) => error instanceof GoogleError && error.reason === 'disconnected')
        ? 'disconnected'
        : 'unavailable',
    );
  }
  const unchecked = [...new Set(broken.map(({ entry }) => entry.name))];
  const found = new Map<string, { title: string; start: string; end: string; at: number }>();
  const standing = new Set<string>();
  for (const { entry, period, events } of answers) {
    if (events === undefined) continue;
    for (const candidate of events.events) {
      const candidateStart = instantOfEvent(candidate.start);
      const candidateEnd = instantOfEvent(candidate.end);
      if (candidateStart === undefined || candidateEnd === undefined) continue;
      if (candidateStart >= period.endInstant || candidateEnd <= period.startInstant) continue;
      if (candidate.status !== 'cancelled') {
        standing.add(candidate.id);
        if (candidate.recurringEventId !== undefined) standing.add(candidate.recurringEventId);
      }
      if (isExcluded(candidate, entry, exclude)) continue;
      found.set(`${entry.id}/${candidate.id}/${String(candidateStart)}`, {
        title: shortened(candidate.summary ?? 'Sans titre', 200),
        start: stampOf(candidate.start.dateTime, zone) ?? '',
        end: stampOf(candidate.end.dateTime, zone) ?? '',
        at: candidateStart,
      });
    }
  }
  if (found.size === 0) return { unchecked, standing };
  const sorted = [...found.values()].sort((left, right) => left.at - right.at);
  return {
    overlaps: {
      count: sorted.length,
      items: sorted
        .slice(0, SHOWN_OVERLAPS)
        .map(({ title, start, end }) => ({ title, start, end })),
    },
    unchecked,
    standing,
  };
}

/** The states of an action still to decide: its event is not in Google yet, as a rule. */
const OPEN_STATES: ReadonlySet<Action['state']> = new Set(['pending', 'running', 'failed']);

/**
 * The overlaps of the other proposals of the same reply (#314): the events their cards would
 * create or move, still to decide, that cross one of the slots, each named with its number in
 * the reply, « Garagiste (proposition 1) ». As with Google, an all-day event never counts, nor
 * does a deletion, nor the action itself (`self`, at a modification); one decided is either in
 * Google already (done) or never will be (cancelled). One still open whose event Google already
 * holds under the action's own id (`standing`: an attempt that failed after its write, a
 * « following » change half done) counts there, by Google, never twice.
 */
export function proposalOverlaps(
  proposed: readonly Action[],
  self: string | undefined,
  slots: readonly { start: string; end: string }[],
  allDay: boolean,
  zone: string,
  standing: ReadonlySet<string> = new Set(),
): { title: string; start: string; end: string }[] {
  const periods = slots.flatMap(({ start, end }) => {
    const period = periodOf(start, end, allDay, zone);
    return period === undefined ? [] : [period];
  });
  return proposed.flatMap((action, index) => {
    const card = action.proposal.calendar;
    if (action.id === self || !OPEN_STATES.has(action.state) || card === undefined) return [];
    if (standing.has(eventIdForAction(action.id))) return [];
    if (card.operation === 'delete' || card.event.allDay) return [];
    const { title, start, end } = card.event;
    const other = periodOf(start, end, false, zone);
    if (other === undefined) return [];
    const crosses = periods.some(
      (period) => other.startInstant < period.endInstant && other.endInstant > period.startInstant,
    );
    if (!crosses) return [];
    const name = shortened(title ?? 'Sans titre', 160);
    return [{ title: `${name} (proposition ${String(index + 1)})`, start, end }];
  });
}

/** The overlaps of Google with the ones of the other proposals: by start, three shown at most. */
export function withProposalOverlaps(
  overlaps: CalendarCard['overlaps'],
  proposed: readonly { title: string; start: string; end: string }[],
): CalendarCard['overlaps'] {
  if (proposed.length === 0) return overlaps;
  const items = [...(overlaps?.items ?? []), ...proposed].sort((left, right) =>
    left.start < right.start ? -1 : left.start > right.start ? 1 : 0,
  );
  return {
    count: (overlaps?.count ?? 0) + proposed.length,
    items: items.slice(0, SHOWN_OVERLAPS),
  };
}

/** The calendars left unread, as a card holds them: counted, three named at most. */
export type UncheckedCalendars = NonNullable<CalendarCard['uncheckedCalendars']>;

/** The calendars a card names among the ones left unread, as for the overlaps. */
const SHOWN_UNCHECKED = 3;

/** The calendars left unread as a card holds them, `undefined` when none was. */
export function uncheckedOf(names: readonly string[]): UncheckedCalendars | undefined {
  const [first, ...others] = names;
  if (first === undefined) return undefined;
  return { count: names.length, names: [first, ...others.slice(0, SHOWN_UNCHECKED - 1)] };
}

/** The line a card and a detail say the calendars left unread with. */
export function uncheckedLine({ count, names }: UncheckedCalendars): string {
  const rest = count - names.length;
  const list =
    rest > 0
      ? `les agendas ${names.join(', ')} et ${String(rest)} ${rest === 1 ? 'autre' : 'autres'}`
      : names.length === 1
        ? `l’agenda ${names[0] ?? ''}`
        : `les agendas ${names.slice(0, -1).join(', ')} et ${names.at(-1) ?? ''}`;
  return `Chevauchements non vérifiés dans ${list}.`;
}

/** Whether a candidate event does not count as an overlap. */
function isExcluded(
  candidate: EventInfo,
  entry: SnapshotEntry,
  exclude: OverlapExclusion,
): boolean {
  if (candidate.status === 'cancelled') return true;
  if (candidate.transparency === 'transparent') return true;
  if (candidate.start.date !== undefined) return true;
  if (
    candidate.self !== undefined &&
    !candidate.self.organizer &&
    candidate.self.responseStatus === 'declined'
  ) {
    return true;
  }
  if (exclude.calendarId === entry.id && candidate.id === exclude.eventId) return true;
  if (
    exclude.seriesId !== undefined &&
    (candidate.id === exclude.seriesId || candidate.recurringEventId === exclude.seriesId) &&
    entry.id === exclude.calendarId
  ) {
    return true;
  }
  return false;
}

/** The day as the card and the detail say it: « mardi 8 décembre ». */
export function frenchDay(day: string): string {
  const instant = Date.parse(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(instant);
}

/** The day of the week in French, alone: « mardi ». */
export function frenchWeekday(day: string): string {
  const instant = Date.parse(`${day}T12:00:00Z`);
  return new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', weekday: 'long' }).format(instant);
}

/** The time as the card and the detail say it: « 14 h 30 », « 14 h ». */
export function frenchTime(stamp: string): string {
  const time = stamp.includes('T') ? stamp.slice(11) : undefined;
  if (time === undefined) return 'toute la journée';
  const [hours = '', minutes = ''] = time.split(':');
  return minutes === '00' ? `${hours} h` : `${hours} h ${minutes}`;
}

/** The French text of the rules of a series: « Chaque semaine, le mardi », « Se répète » otherwise. */
export function recurrenceText(recurrence: readonly string[] | undefined): string | undefined {
  if (recurrence === undefined) return undefined;
  const rules = recurrence.filter((line) => line.toUpperCase().startsWith('RRULE:'));
  // One rule alone: the EXDATE and RDATE lines say when an occurrence is away, not when the
  // series repeats, and the text of the rule stands.
  if (rules.length !== 1) return 'Se répète';
  const parts = new Map<string, string>();
  for (const piece of (rules[0] ?? '').slice(6).split(';')) {
    const [key, value] = piece.split('=');
    if (key !== undefined && value !== undefined) parts.set(key.toUpperCase(), value);
  }
  const freq: string | undefined = parts.get('FREQ')?.toUpperCase();
  const interval = Number(parts.get('INTERVAL') ?? '1');
  if (!Number.isInteger(interval) || interval < 1) return 'Se répète';
  const byday = (parts.get('BYDAY') ?? '').split(',').filter((day) => day !== '');
  const dayNames: Record<string, string> = {
    MO: 'lundi',
    TU: 'mardi',
    WE: 'mercredi',
    TH: 'jeudi',
    FR: 'vendredi',
    SA: 'samedi',
    SU: 'dimanche',
  };
  const days = byday.every((day) => /^[A-Z]{2}$/.test(day))
    ? byday.map((day) => dayNames[day]).filter((name) => name !== undefined)
    : undefined;
  if (byday.length > 0 && days?.length !== byday.length) return 'Se répète';
  const list = (items: string[]): string =>
    items.length <= 1
      ? (items[0] ?? '')
      : `${items.slice(0, -1).join(', ')} et ${items.at(-1) ?? ''}`;
  switch (freq) {
    case 'DAILY':
      if (byday.length > 0) return 'Se répète';
      return interval === 1 ? 'Chaque jour' : `Tous les ${String(interval)} jours`;
    case 'WEEKLY': {
      const base = interval === 1 ? 'Chaque semaine' : `Toutes les ${String(interval)} semaines`;
      // The article before each day: « le lundi et le jeudi ».
      return days === undefined || days.length === 0
        ? base
        : `${base}, ${list(days.map((day) => `le ${day}`))}`;
    }
    case 'MONTHLY': {
      const dayOfMonth = parts.get('BYMONTHDAY');
      const base = interval === 1 ? 'Chaque mois' : `Tous les ${String(interval)} mois`;
      if (dayOfMonth !== undefined && /^\d{1,2}$/.test(dayOfMonth)) {
        return `${base}, le ${dayOfMonth}`;
      }
      if (byday.length > 0) return 'Se répète';
      return base;
    }
    case 'YEARLY':
      if (byday.length > 0 || parts.get('BYMONTHDAY') !== undefined) return 'Se répète';
      return interval === 1 ? 'Chaque année' : `Tous les ${String(interval)} ans`;
    case undefined:
    default:
      return 'Se répète';
  }
}

/** The event identifier a creation or a new series takes, from the action's own: no duplicate. */
export function eventIdForAction(actionId: string): string {
  return actionId.replaceAll('-', '').toLowerCase();
}

/** The address of an event the result may carry: https, on Google Calendar's own names only. */
export function resultLink(htmlLink: string | undefined): string | undefined {
  if (htmlLink === undefined) return undefined;
  try {
    const url = new URL(htmlLink);
    if (url.protocol !== 'https:') return undefined;
    if (url.hostname !== 'www.google.com' && url.hostname !== 'calendar.google.com') {
      return undefined;
    }
    return url.href.length <= 2048 ? url.href : undefined;
  } catch {
    return undefined;
  }
}

// For the model, which may relay them: fixed, without any detail of the failure.
export const CALENDAR_WRITE_UNAVAILABLE =
  'Google Calendar is unavailable: tell the owner you could not propose it, and answer with ' +
  'what you know.';
// For the owner, on a modification or a review: fixed too.
const CALENDAR_WRITE_UNAVAILABLE_FOR_OWNER =
  'Google Agenda ne répond pas. Ta proposition est gardée, réessaie dans un instant.';

/** The agenda disconnected, for the owner, as `calendarDisconnected` says it to the model. */
function calendarDisconnectedForOwner(appConnect: boolean): string {
  return appConnect
    ? "L'agenda est déconnecté : reconnecte-le dans Réglages › Google."
    : "L'agenda est déconnecté : reconnecte-le depuis le PC.";
}

/**
 * Why a card cannot be built when Google fails, for the model and the owner: two distinct
 * breakdowns, the connection lost and Google down.
 */
export function proposalUnavailableOf(
  error: GoogleError,
  appConnect: boolean,
): ProposalUnavailable {
  if (error.reason === 'disconnected') {
    return new ProposalUnavailable(
      calendarDisconnected(appConnect),
      calendarDisconnectedForOwner(appConnect),
    );
  }
  return new ProposalUnavailable(CALENDAR_WRITE_UNAVAILABLE, CALENDAR_WRITE_UNAVAILABLE_FOR_OWNER);
}

/** Why a write to Google failed, for the model and the card: fixed, never the original error. */
export function writeFailureOf(
  error: unknown,
  signal: AbortSignal,
  appConnect: boolean,
): ToolResult {
  if (signal.aborted) throw error;
  if (error instanceof GoogleError && error.reason === 'disconnected') {
    return {
      ok: false,
      error: calendarDisconnected(appConnect),
      outage: true,
      failure: 'disconnected',
    };
  }
  if (error instanceof GoogleError) {
    return { ok: false, error: CALENDAR_WRITE_UNAVAILABLE, outage: true, failure: 'outage' };
  }
  throw error;
}
