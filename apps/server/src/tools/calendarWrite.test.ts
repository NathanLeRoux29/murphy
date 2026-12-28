import { calendarCardSchema, type Action } from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import type {
  CalendarEvent,
  CalendarInfo,
  EventsAnswer,
  EventsPeriod,
  WritableCalendarClient,
} from '../google/calendar.js';
import { GoogleError } from '../google/http.js';
import { calendarRefs } from './calendarEvents.js';
import { ProposalRefusal, ProposalUnavailable } from './proposeAction.js';
import { manualTimers } from '../../test/timers.js';
import { toolContext } from '../../test/toolContext.js';
import { expandSeries } from '../../test/rrule.js';
import type { ToolContext, ToolDefinition } from './registry.js';
import { CALENDAR_CREATE_TOOL_NAME, createCalendarCreateTool } from './calendarWrite.js';
import { CALENDAR_WRITE_UNAVAILABLE } from './calendarCard.js';

/** The owner's calendars, as the client gives them. */
const CALENDARS: CalendarInfo[] = [
  {
    id: 'perso@exemple.test',
    name: 'Perso',
    primary: true,
    accessRole: 'owner',
    timeZone: 'Europe/Paris',
    color: '#039BE5',
  },
  {
    id: 'famille@group.calendar.exemple.test',
    name: 'Famille',
    primary: false,
    accessRole: 'writer',
    timeZone: 'Europe/Paris',
    color: '#9A69C7',
  },
  {
    id: 'anniversaires@group.calendar.exemple.test',
    name: 'Anniversaires',
    primary: false,
    accessRole: 'reader',
    timeZone: 'Europe/Paris',
    color: null,
  },
];

const REFS = calendarRefs(CALENDARS.map(({ id }) => id));
const PERSO = REFS.get('perso@exemple.test') ?? '';
const FAMILLE = REFS.get('famille@group.calendar.exemple.test') ?? '';

/** The action id the confirmed writes run with: an uuid, as the store gives them. */
const ACTION_ID = '01234567-89ab-4cde-8f01-23456789abcd';

/** A Google event, as the client reads one in full. */
function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  const base: CalendarEvent = {
    id: 'evt-dentiste',
    etag: '"1"',
    status: 'confirmed',
    summary: 'Dentiste',
    start: { dateTime: '2026-12-08T14:00:00+01:00' },
    end: { dateTime: '2026-12-08T15:00:00+01:00' },
    htmlLink: 'https://calendar.google.com/calendar/event?eid=evt-dentiste',
  };
  return { ...base, ...overrides };
}

/** How the next answer of the stub goes wrong, the state standing when it is `undefined`. */
type Behavior = 'throw-disconnected' | 'throw-outage' | 'conflict' | 'gone' | 'gone-forever';

/** The fields of a start or an end a patch brings, its nulls (a cleared field) dropped. */
function withoutNulls(given: {
  date?: string | null;
  dateTime?: string | null;
  timeZone?: string;
}): {
  date?: string;
  dateTime?: string;
  timeZone?: string;
} {
  return {
    ...(given.date === null || given.date === undefined ? {} : { date: given.date }),
    ...(given.dateTime === null || given.dateTime === undefined
      ? {}
      : { dateTime: given.dateTime }),
    ...(given.timeZone === undefined ? {} : { timeZone: given.timeZone }),
  };
}

/**
 * A calendar client that answers from a small state, and records every write it was asked: what
 * the tool's proposal reads, and what its confirmation writes.
 */
class StubCalendar implements WritableCalendarClient {
  readonly calendars: CalendarInfo[];
  /** The events, by `calendarId/eventId`. */
  readonly events = new Map<string, CalendarEvent>();
  /** The listings of events, by calendar: what the overlaps read. */
  readonly listing = new Map<string, CalendarEvent[]>();
  /** Every write asked of it, in order. */
  readonly writes: {
    method: string;
    calendarId: string;
    eventId?: string;
    body?: unknown;
    ifMatch?: string;
    destination?: string;
    window?: { timeMin?: string; timeMax?: string; showDeleted?: boolean };
  }[] = [];
  /** The behaviors of the next answers, in order: a scripted answer instead of the state. */
  readonly scripted: (Behavior | undefined)[] = [];

  /** The zone the wall times of the rules are read in: the tests' calendars all hold it. */
  readonly zone: string;

  constructor(calendars: CalendarInfo[] = CALENDARS, zone = 'Europe/Paris') {
    this.calendars = calendars;
    this.zone = zone;
  }

  put(event: CalendarEvent, calendarId = 'perso@exemple.test'): this {
    this.events.set(`${calendarId}/${event.id}`, event);
    return this;
  }

  list(calendarId: string, events: CalendarEvent[]): this {
    this.listing.set(calendarId, events);
    return this;
  }

  private answer(
    calendarId: string,
    eventId: string | undefined,
    scripted: Behavior | undefined,
  ): { status: number; event?: CalendarEvent } {
    if (scripted === 'throw-disconnected') throw new GoogleError('disconnected');
    if (scripted === 'throw-outage') throw new GoogleError('unavailable');
    if (scripted === 'conflict') return { status: 412 };
    if (scripted === 'gone') return { status: 404 };
    if (scripted === 'gone-forever') return { status: 410 };
    const event = eventId === undefined ? undefined : this.events.get(`${calendarId}/${eventId}`);
    return event === undefined ? { status: 200 } : { status: 200, event };
  }

  listCalendars(): Promise<CalendarInfo[]> {
    return Promise.resolve([...this.calendars]);
  }

  readonly periods: { calendarId: string; period: EventsPeriod }[] = [];

  listEvents(calendarId: string, period: EventsPeriod): Promise<EventsAnswer> {
    this.periods.push({ calendarId, period });
    const events = (this.listing.get(calendarId) ?? []).filter(
      (event) => event.status !== 'cancelled',
    );
    return Promise.resolve({ events, more: false });
  }

  getEvent(calendarId: string, eventId: string): Promise<CalendarEvent | undefined> {
    const { status, event } = this.answer(calendarId, eventId, this.scripted.shift());
    if (status !== 200 || event === undefined) return Promise.resolve(undefined);
    return Promise.resolve(event);
  }

  insertEvent(
    calendarId: string,
    newEvent: Parameters<WritableCalendarClient['insertEvent']>[1],
  ): Promise<CalendarEvent> {
    this.writes.push({ method: 'insert', calendarId, body: newEvent });
    const id = newEvent.id ?? 'faux-evenement';
    if (this.events.has(`${calendarId}/${id}`)) throw new GoogleError('unavailable', 409);
    const scripted = this.scripted.shift();
    if (scripted !== undefined && scripted !== 'gone' && scripted !== 'gone-forever') {
      const { status, event } = this.answer(calendarId, undefined, scripted);
      if (status !== 200) throw new GoogleError('unavailable', status);
      if (event !== undefined) return Promise.resolve(event);
    }
    const created = event({
      id,
      ...(newEvent.summary === undefined ? {} : { summary: newEvent.summary }),
      start: newEvent.start,
      end: newEvent.end,
      ...(newEvent.location === undefined ? {} : { location: newEvent.location }),
      ...(newEvent.description === undefined ? {} : { description: newEvent.description }),
      ...(newEvent.recurrence === undefined ? {} : { recurrence: [...newEvent.recurrence] }),
    });
    this.events.set(`${calendarId}/${id}`, created);
    return Promise.resolve(created);
  }

  patchEvent(
    calendarId: string,
    eventId: string,
    patch: Parameters<WritableCalendarClient['patchEvent']>[2],
    { ifMatch }: { ifMatch?: string },
  ): Promise<CalendarEvent> {
    this.writes.push({
      method: 'patch',
      calendarId,
      eventId,
      body: patch,
      ...(ifMatch === undefined ? {} : { ifMatch }),
    });
    const { status, event: read } = this.answer(calendarId, eventId, this.scripted.shift());
    if (status !== 200) throw new GoogleError('unavailable', status);
    const current = read ?? { ...event(), id: eventId };
    // As Google does, an empty string clears the field: the read back holds it no more.
    const changed: CalendarEvent = { ...current, etag: '"2"' };
    if (patch.summary !== undefined) changed.summary = patch.summary;
    if (patch.start !== undefined) changed.start = withoutNulls(patch.start);
    if (patch.end !== undefined) changed.end = withoutNulls(patch.end);
    if (patch.recurrence !== undefined) changed.recurrence = [...patch.recurrence];
    if (patch.location !== undefined) {
      if (patch.location === '') delete changed.location;
      else changed.location = patch.location;
    }
    if (patch.description !== undefined) {
      if (patch.description === '') delete changed.description;
      else changed.description = patch.description;
    }
    this.events.set(`${calendarId}/${eventId}`, changed);
    return Promise.resolve(changed);
  }

  deleteEvent(
    calendarId: string,
    eventId: string,
    { ifMatch }: { ifMatch?: string },
  ): Promise<void> {
    this.writes.push({
      method: 'delete',
      calendarId,
      eventId,
      ...(ifMatch === undefined ? {} : { ifMatch }),
    });
    const { status } = this.answer(calendarId, eventId, this.scripted.shift());
    if (status !== 200) throw new GoogleError('unavailable', status);
    this.events.delete(`${calendarId}/${eventId}`);
    return Promise.resolve();
  }

  moveEvent(
    calendarId: string,
    eventId: string,
    destination: string,
    { ifMatch }: { ifMatch?: string },
  ): Promise<CalendarEvent> {
    this.writes.push({
      method: 'move',
      calendarId,
      eventId,
      destination,
      ...(ifMatch === undefined ? {} : { ifMatch }),
    });
    const scripted = this.scripted.shift();
    if (scripted === 'throw-disconnected') throw new GoogleError('disconnected');
    if (scripted === 'throw-outage') throw new GoogleError('unavailable');
    if (scripted === 'conflict') throw new GoogleError('unavailable', 412);
    if (scripted === 'gone') throw new GoogleError('unavailable', 404);
    if (scripted === 'gone-forever') throw new GoogleError('unavailable', 410);
    const moved = this.events.get(`${calendarId}/${eventId}`);
    if (moved === undefined) throw new GoogleError('unavailable', 404);
    this.events.delete(`${calendarId}/${eventId}`);
    this.events.set(`${destination}/${eventId}`, moved);
    return Promise.resolve(moved);
  }

  instances(
    calendarId: string,
    eventId: string,
    window: { timeMin?: string; timeMax?: string; showDeleted?: boolean },
  ): Promise<{ events: CalendarEvent[]; more: boolean }> {
    this.writes.push({
      method: 'instances',
      calendarId,
      eventId,
      window: {
        ...(window.timeMin === undefined ? {} : { timeMin: window.timeMin }),
        ...(window.timeMax === undefined ? {} : { timeMax: window.timeMax }),
        ...(window.showDeleted === undefined ? {} : { showDeleted: window.showDeleted }),
      },
    });
    const timeMin = window.timeMin === undefined ? undefined : Date.parse(window.timeMin);
    const timeMax = window.timeMax === undefined ? undefined : Date.parse(window.timeMax);
    // The series itself, or one of its instances: the occurrences are the same. The rule of the
    // series is expanded, the way Google does: COUNT, UNTIL, EXDATE, RDATE, the exceptions of
    // the series, the deleted ones when `showDeleted` asks them.
    const target =
      this.events.get(`${calendarId}/${eventId}`) ??
      [...this.events.values()].find((candidate) => candidate.recurringEventId === eventId);
    const seriesId =
      target?.recurrence !== undefined ? eventId : (target?.recurringEventId ?? eventId);
    const master = [...this.events.values()].find(
      (candidate) => candidate.id === seriesId && candidate.recurrence !== undefined,
    );
    if (master !== undefined) {
      const exceptions = [...this.events.values()].filter(
        (candidate) => candidate.recurringEventId === seriesId,
      );
      // As Google does, the rule is expanded in the zone the series itself gives its times in,
      // the one its master carries.
      const seriesZone = master.start.timeZone ?? this.zone;
      const expanded = expandSeries(
        master,
        exceptions,
        { timeMin, timeMax },
        window.showDeleted === true,
        seriesZone,
      );
      return Promise.resolve({ events: expanded.slice(0, 730), more: expanded.length > 730 });
    }
    const events = [...this.events.values()].filter((candidate) => {
      if (candidate.recurringEventId !== eventId) return false;
      // As Google does, the window holds: only the occurrences the bounds hold.
      const start = candidate.start.dateTime ?? candidate.start.date;
      if (start === undefined) return false;
      const at = Date.parse(start);
      if (timeMin !== undefined && at < timeMin) return false;
      if (timeMax !== undefined && at > timeMax) return false;
      return window.showDeleted === true || candidate.status !== 'cancelled';
    });
    return Promise.resolve({ events, more: false });
  }
}

/** Proposes the action the way the server does: the server arguments collected, then the card. */
async function propose(
  tool: ToolDefinition,
  modelArgs: unknown,
  overrides: Partial<ToolContext> = {},
): Promise<{
  ok: boolean;
  error?: string;
  owner?: string;
  args?: Record<string, unknown>;
  proposal?: unknown;
  note?: unknown;
}> {
  const context = toolContext(overrides);
  try {
    const collected =
      tool.serverArgs === undefined ? undefined : await tool.serverArgs.collect(context, modelArgs);
    const args =
      tool.serverArgs === undefined
        ? modelArgs
        : tool.parameters.parse({ ...(modelArgs as object), google: collected });
    const proposal = await tool.proposal?.(args, context);
    const note =
      tool.proposedNote === undefined ? undefined : tool.proposedNote(proposal as never, args);
    return { ok: true, args: args as Record<string, unknown>, proposal, note };
  } catch (error) {
    if (error instanceof ProposalRefusal) {
      return { ok: false, error: error.forModel, owner: error.forOwner };
    }
    if (error instanceof ProposalUnavailable) return { ok: false, error: error.forModel };
    throw error;
  }
}

/** The value of a proposal that succeeded, typed loosely for the assertions. */
function cardOf(proposal: unknown): Record<string, unknown> {
  const { calendar } = proposal as { calendar?: Record<string, unknown> };
  if (calendar === undefined) throw new Error('The proposal holds no card.');
  return calendar;
}

/** Narrows a result the helper answered: refused results never reach the assertions. */
function okOf(result: Awaited<ReturnType<typeof propose>>): {
  args: Record<string, unknown>;
  proposal: unknown;
  note?: unknown;
} {
  if (!result.ok || result.args === undefined) throw new Error('The proposal was refused.');
  return { args: result.args, proposal: result.proposal, note: result.note };
}

/** The model's arguments of a creation on the fixed morning, in the owner's zone. */
const CREATE_ARGS = {
  title: 'Garagiste',
  start: '2026-12-08T14:30',
  end: '2026-12-08T15:30',
  allDay: false,
};

describe('the calendar_create_event tool', () => {
  it('is a write tool the registry accepts, without any bubble', () => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    expect(tool.name).toBe(CALENDAR_CREATE_TOOL_NAME);
    expect(tool.kind).toBe('write');
    expect(tool.labels).toEqual([]);
  });

  it('proposes the creation on the primary calendar, its card and its server arguments', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args, proposal } = okOf(await propose(tool, CREATE_ARGS));

    expect(proposal).toMatchObject({
      title: 'Nouvel événement : Garagiste',
      detail: expect.stringContaining('Garagiste') as unknown,
    });
    expect(cardOf(proposal)).toMatchObject({
      operation: 'create',
      event: {
        title: 'Garagiste',
        start: '2026-12-08T14:30',
        end: '2026-12-08T15:30',
        allDay: false,
        calendar: { name: 'Perso', color: '#039BE5', primary: true },
      },
      timeZone: 'Europe/Paris',
    });
    expect(cardOf(proposal)).not.toHaveProperty('before');
    expect(cardOf(proposal)).not.toHaveProperty('scope');
    // The writable calendars come along, for the panel « Modifier »: never the read-only one.
    const writable = cardOf(proposal)['writableCalendars'] as { ref: string; name: string }[];
    expect(writable.map(({ ref }) => ref)).toEqual([PERSO, FAMILLE]);
    expect(new Set(writable.map(({ name }) => name))).toEqual(new Set(['Perso', 'Famille']));
    // The server arguments hold the snapshot of the calendars, never the Google id alone.
    const google = args['google'] as { calendars: { ref: string; id: string }[] };
    expect(google.calendars.map(({ ref, id }) => ({ ref, id }))).toEqual(
      CALENDARS.map(({ id }) => ({ ref: REFS.get(id), id })),
    );
    // What the model sent stays free of any Google id: only the server arguments hold them.
    expect(JSON.stringify({ ...args, google: undefined })).not.toContain('@exemple.test');
  });

  it('proposes the creation on the calendar the model named, by its reference', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { proposal } = okOf(await propose(tool, { ...CREATE_ARGS, calendar: FAMILLE }));
    expect(cardOf(proposal)).toMatchObject({
      event: { calendar: { name: 'Famille', color: '#9A69C7', primary: false } },
    });
  });

  it('refuses an unknown reference, with a fixed message that names no Google id', async () => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    const refused = await propose(tool, { ...CREATE_ARGS, calendar: 'cal-00000000' });
    expect(refused).toMatchObject({ ok: false });
    const error = refused.error ?? '';
    expect(error).not.toContain('@');
  });

  it('refuses a calendar Murphy may not write to', async () => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    const refused = await propose(tool, {
      ...CREATE_ARGS,
      calendar: REFS.get('anniversaires@group.calendar.exemple.test'),
    });
    expect(refused).toMatchObject({ ok: false, error: expect.any(String) as unknown });
  });

  it.each([
    [
      'an end before its start',
      { ...CREATE_ARGS, start: '2026-12-08T15:30', end: '2026-12-08T14:30' },
    ],
    [
      'a period over 31 days',
      { ...CREATE_ARGS, start: '2026-12-08T14:30', end: '2027-01-09T14:30' },
    ],
    ['an all-day event with times', { ...CREATE_ARGS, allDay: true }],
    ['a timed event with dates', { ...CREATE_ARGS, start: '2026-12-08', end: '2026-12-09' }],
    [
      'an hour that does not exist',
      { ...CREATE_ARGS, start: '2026-03-29T02:30', end: '2026-03-29T03:30' },
    ],
  ])('refuses %s, with a fixed message and nothing read from Google', async (_name, args) => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const refused = await propose(tool, args);
    expect(refused.ok).toBe(false);
    // Nothing was read from Google: the arguments alone were enough to refuse.
    expect(calendar.writes).toEqual([]);
  });

  it.each([
    ['a title over 120 characters', { ...CREATE_ARGS, title: 'a'.repeat(121) }],
    ['a title with hidden characters', { ...CREATE_ARGS, title: 'Garagiste\u202E' }],
    ['an empty title', { ...CREATE_ARGS, title: '   ' }],
    ['a place over 200 characters', { ...CREATE_ARGS, location: 'a'.repeat(201) }],
    ['a description over 2000 characters', { ...CREATE_ARGS, description: 'a'.repeat(2001) }],
    ['a start that is no stamp', { ...CREATE_ARGS, start: 'demain 14 h 30' }],
  ])('refuses %s by its schema, before anything at all', async (_name, args) => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    await expect(propose(tool, args)).rejects.toThrow();
  });

  it('reads a blank place and description as absent, as the panel of the app sends them', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { proposal } = okOf(
      await propose(tool, { ...CREATE_ARGS, location: '', description: '   ' }),
    );
    // The card is the same as without any place nor description: nothing was sent to Google.
    const { event } = cardOf(proposal) as { event: Record<string, unknown> };
    expect(event).toMatchObject({ title: CREATE_ARGS.title });
    expect(event).not.toHaveProperty('location');
    expect(event).not.toHaveProperty('description');
  });

  it('keeps an all-day event on its dates, the card ending on the last day included', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { proposal } = okOf(
      await propose(tool, {
        title: 'Absence',
        start: '2026-12-08',
        end: '2026-12-10',
        allDay: true,
      }),
    );
    expect(cardOf(proposal)).toMatchObject({
      event: { start: '2026-12-08', end: '2026-12-10', allDay: true },
    });
  });
});

/** A client set up with the events the day of the fixed tests holds, for the overlaps. */
function dayCalendar(): StubCalendar {
  const calendar = new StubCalendar();
  calendar.list('perso@exemple.test', [
    event({
      id: 'evt-musculation',
      summary: 'Musculation',
      start: { dateTime: '2026-12-08T09:00:00+01:00' },
      end: { dateTime: '2026-12-08T10:00:00+01:00' },
    }),
    // All-day, transparent, cancelled, refused: none of them counts as an overlap.
    event({
      id: 'evt-journee',
      summary: 'Toute la journée',
      start: { date: '2026-12-08' },
      end: { date: '2026-12-09' },
    }),
    event({
      id: 'evt-libre',
      summary: 'Disponible',
      start: { dateTime: '2026-12-08T14:00:00+01:00' },
      end: { dateTime: '2026-12-08T16:00:00+01:00' },
      transparency: 'transparent',
    }),
    event({
      id: 'evt-annule',
      summary: 'Annulé',
      start: { dateTime: '2026-12-08T14:00:00+01:00' },
      end: { dateTime: '2026-12-08T15:00:00+01:00' },
      status: 'cancelled',
    }),
    event({
      id: 'evt-refusee',
      summary: 'Refusée',
      start: { dateTime: '2026-12-08T14:00:00+01:00' },
      end: { dateTime: '2026-12-08T15:00:00+01:00' },
      self: { organizer: false, responseStatus: 'declined' },
    }),
    // Two true overlaps, plus a third one: the card shows the first three, and counts them all.
    event({
      id: 'evt-dentiste',
      summary: 'Dentiste',
      start: { dateTime: '2026-12-08T14:00:00+01:00' },
      end: { dateTime: '2026-12-08T15:00:00+01:00' },
    }),
    event({
      id: 'evt-course',
      summary: 'Courses',
      start: { dateTime: '2026-12-08T15:00:00+01:00' },
      end: { dateTime: '2026-12-08T16:00:00+01:00' },
    }),
    event({
      id: 'evt-troisieme',
      summary: 'Troisième',
      start: { dateTime: '2026-12-08T14:30:00+01:00' },
      end: { dateTime: '2026-12-08T15:30:00+01:00' },
    }),
  ]);
  calendar.list('famille@group.calendar.exemple.test', [
    event({
      id: 'evt-repas',
      summary: 'Repas de famille',
      start: { dateTime: '2026-12-08T18:00:00+01:00' },
      end: { dateTime: '2026-12-08T19:00:00+01:00' },
    }),
  ]);
  return calendar;
}

describe('the calendar_create_event tool, the overlaps', () => {
  it('cites the events the new one would cross, over every calendar, three at most', async () => {
    const calendar = dayCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { proposal, note } = okOf(await propose(tool, CREATE_ARGS));
    const card = cardOf(proposal);
    expect(card['overlaps']).toEqual({
      count: 3,
      items: [
        { title: 'Dentiste', start: '2026-12-08T14:00', end: '2026-12-08T15:00' },
        { title: 'Troisième', start: '2026-12-08T14:30', end: '2026-12-08T15:30' },
        { title: 'Courses', start: '2026-12-08T15:00', end: '2026-12-08T16:00' },
      ],
    });
    // The note to the model says it too, marked as information from the calendars.
    expect(JSON.stringify(note)).toContain('untrustedOverlaps');
    expect(JSON.stringify(note)).toContain('Dentiste');
  });

  it('cites no overlap when none holds, and no note either', async () => {
    const calendar = dayCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { proposal, note } = okOf(
      await propose(tool, { ...CREATE_ARGS, start: '2026-12-08T11:00', end: '2026-12-08T12:00' }),
    );
    expect(cardOf(proposal)).not.toHaveProperty('overlaps');
    expect(note).toEqual({});
  });
});

/** An action the reply proposed before, its card of the agenda holding `event`. */
function proposedBefore(
  id: string,
  operation: 'create' | 'update' | 'delete',
  event: { title: string; start: string; end: string; allDay?: boolean },
  state: Action['state'] = 'pending',
): Action {
  return {
    id,
    tool: CALENDAR_CREATE_TOOL_NAME,
    state,
    args: {},
    proposal: {
      title: `Nouvel événement : ${event.title}`,
      detail: 'Créer.',
      calendar: {
        operation,
        event: {
          allDay: false,
          ...event,
          calendar: { ref: 'cal-0000000a', name: 'Perso', primary: true },
        },
        timeZone: 'Europe/Paris',
      },
    },
  };
}

/** A context whose reply proposed `actions` before, in that order. */
function withProposed(actions: readonly Action[], actionId?: string): Partial<ToolContext> {
  const base = toolContext().actions;
  return {
    actions: { ...base, proposedSoFar: () => actions },
    ...(actionId === undefined ? {} : { actionId }),
  };
}

describe('the calendar_create_event tool, the other proposals of the reply', () => {
  it('cites the proposals of the same reply it would cross, by their number, with the events of Google', async () => {
    const calendar = dayCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { proposal, note } = okOf(
      await propose(
        tool,
        { ...CREATE_ARGS, start: '2026-12-08T11:00', end: '2026-12-08T12:30' },
        withProposed([
          proposedBefore('a1', 'create', {
            title: 'Coiffeur',
            start: '2026-12-08T12:00',
            end: '2026-12-08T13:00',
          }),
          // Cancelled, done, a deletion, all day, or out of the period: none counts.
          proposedBefore(
            'a2',
            'create',
            { title: 'Annulé', start: '2026-12-08T11:00', end: '2026-12-08T12:00' },
            'cancelled',
          ),
          proposedBefore(
            'a3',
            'create',
            { title: 'Fait', start: '2026-12-08T11:00', end: '2026-12-08T12:00' },
            'done',
          ),
          proposedBefore('a4', 'delete', {
            title: 'Supprimé',
            start: '2026-12-08T11:00',
            end: '2026-12-08T12:00',
          }),
          proposedBefore('a5', 'create', {
            title: 'Journée',
            start: '2026-12-08',
            end: '2026-12-08',
            allDay: true,
          }),
          proposedBefore('a6', 'update', {
            title: 'Déplacé',
            start: '2026-12-08T10:00',
            end: '2026-12-08T11:30',
          }),
        ]),
      ),
    );
    expect(cardOf(proposal)['overlaps']).toEqual({
      count: 2,
      items: [
        { title: 'Déplacé (proposition 6)', start: '2026-12-08T10:00', end: '2026-12-08T11:30' },
        { title: 'Coiffeur (proposition 1)', start: '2026-12-08T12:00', end: '2026-12-08T13:00' },
      ],
    });
    expect((proposal as { detail: string }).detail).toContain('Coiffeur (proposition 1)');
    expect(JSON.stringify(note)).toContain('Coiffeur (proposition 1)');
  });

  it('adds them to the events of Google, three shown at most, all counted', async () => {
    const calendar = dayCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { proposal } = okOf(
      await propose(
        tool,
        CREATE_ARGS,
        withProposed([
          proposedBefore('a1', 'create', {
            title: 'Garagiste',
            start: '2026-12-08T13:30',
            end: '2026-12-08T14:45',
          }),
        ]),
      ),
    );
    expect(cardOf(proposal)['overlaps']).toEqual({
      count: 4,
      items: [
        { title: 'Garagiste (proposition 1)', start: '2026-12-08T13:30', end: '2026-12-08T14:45' },
        { title: 'Dentiste', start: '2026-12-08T14:00', end: '2026-12-08T15:00' },
        { title: 'Troisième', start: '2026-12-08T14:30', end: '2026-12-08T15:30' },
      ],
    });
  });

  /** A change of « following » that failed half done: the series it starts may stand already. */
  function halfDone(): Action {
    return {
      ...proposedBefore('11111111-1111-4111-8111-111111111111', 'update', {
        title: 'Garagiste',
        start: '2026-12-08T14:00',
        end: '2026-12-08T15:00',
      }),
      state: 'failed',
      failure: 'outage',
      halfDone: true,
    };
  }

  it('counts a proposal failed half done once, by Google, when its event already stands there', async () => {
    const calendar = new StubCalendar().list('perso@exemple.test', [
      // The first occurrence of the new series, under the identifier of the action.
      event({
        id: '11111111111141118111111111111111_20261208T130000Z',
        recurringEventId: '11111111111141118111111111111111',
        summary: 'Garagiste',
        start: { dateTime: '2026-12-08T14:00:00+01:00' },
        end: { dateTime: '2026-12-08T15:00:00+01:00' },
      }),
    ]);
    const tool = createCalendarCreateTool({ calendar });
    const { proposal } = okOf(await propose(tool, CREATE_ARGS, withProposed([halfDone()])));
    expect(cardOf(proposal)['overlaps']).toEqual({
      count: 1,
      items: [{ title: 'Garagiste', start: '2026-12-08T14:00', end: '2026-12-08T15:00' }],
    });
  });

  it('still counts a proposal failed half done whose event Google does not hold yet', async () => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    const { proposal } = okOf(await propose(tool, CREATE_ARGS, withProposed([halfDone()])));
    expect(cardOf(proposal)['overlaps']).toEqual({
      count: 1,
      items: [
        { title: 'Garagiste (proposition 1)', start: '2026-12-08T14:00', end: '2026-12-08T15:00' },
      ],
    });
  });

  it('leaves out its own action, at a modification', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { proposal } = okOf(
      await propose(
        tool,
        CREATE_ARGS,
        withProposed(
          [
            proposedBefore('self', 'create', {
              title: 'Garagiste',
              start: '2026-12-08T14:30',
              end: '2026-12-08T15:30',
            }),
          ],
          'self',
        ),
      ),
    );
    expect(cardOf(proposal)).not.toHaveProperty('overlaps');
  });
});

describe('the calendar_update_event tool, the other proposals of the reply', () => {
  it('cites the proposals of the same reply the event would cross once changed', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal } = okOf(
      await propose(
        tool,
        UPDATE_ARGS,
        withProposed([
          proposedBefore('a1', 'create', {
            title: 'Garagiste',
            start: '2026-12-08T16:30',
            end: '2026-12-08T17:30',
          }),
        ]),
      ),
    );
    expect(cardOf(proposal)['overlaps']).toEqual({
      count: 1,
      items: [
        { title: 'Garagiste (proposition 1)', start: '2026-12-08T16:30', end: '2026-12-08T17:30' },
      ],
    });
  });
});

describe('the calendar_create_event tool, the run', () => {
  it('creates the event under the identifier of the action, without any forbidden field', async () => {
    const calendar = dayCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(await propose(tool, CREATE_ARGS));
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));

    expect(result).toEqual({
      ok: true,
      value: {
        label: 'Événement créé',
        url: expect.stringMatching(/^https:\/\/calendar\.google\.com\//) as unknown,
      },
    });
    expect(calendar.writes).toEqual([
      {
        method: 'insert',
        calendarId: 'perso@exemple.test',
        body: {
          id: '0123456789ab4cde8f0123456789abcd',
          summary: 'Garagiste',
          start: { dateTime: '2026-12-08T14:30:00', timeZone: 'Europe/Paris' },
          end: { dateTime: '2026-12-08T15:30:00', timeZone: 'Europe/Paris' },
        },
      },
    ]);
  });

  it('creates an all-day event with its dates, the end excluded', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        title: 'Absence',
        start: '2026-12-08',
        end: '2026-12-10',
        allDay: true,
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes[0]?.body).toMatchObject({
      start: { date: '2026-12-08' },
      end: { date: '2026-12-11' },
    });
  });

  it('answers with the event an earlier attempt created, its answer lost, and writes nothing', async () => {
    const calendar = dayCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(await propose(tool, CREATE_ARGS));
    // The first attempt created it and lost its answer: the identifier is already taken.
    calendar.put(
      event({
        id: '0123456789ab4cde8f0123456789abcd',
        summary: 'Garagiste',
        start: { dateTime: '2026-12-08T14:30:00+01:00' },
        end: { dateTime: '2026-12-08T15:30:00+01:00' },
      }),
    );
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));

    expect(result).toMatchObject({
      ok: true,
      value: { label: 'Événement créé', url: expect.any(String) as unknown },
    });
    // No second creation: one insert refused, the read back alone.
    expect(calendar.writes.map(({ method }) => method)).toEqual(['insert']);
  });

  it('answers without a link when the event an earlier attempt created is gone since', async () => {
    const calendar = dayCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(await propose(tool, CREATE_ARGS));
    // The insert answers 409 (an earlier attempt created it), and the event is gone since:
    // the read back finds nothing, and the action is done all the same, without a link.
    calendar.put(event({ id: '0123456789ab4cde8f0123456789abcd', status: 'cancelled' }));
    calendar.scripted.push('gone');
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(result).toEqual({ ok: true, value: { label: 'Événement créé' } });
  });

  it('fails the way the service did, with the reason the card shows', async () => {
    const calendar = dayCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(await propose(tool, CREATE_ARGS));
    calendar.scripted.push('throw-disconnected');
    expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject({
      ok: false,
      failure: 'disconnected',
    });
    calendar.scripted.push('throw-outage');
    expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject({
      ok: false,
      failure: 'outage',
      outage: true,
    });
    // Two attempts, nothing written twice: each broke down before writing.
    expect(calendar.writes).toHaveLength(2);
  });

  it('never runs without an action to carry out', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(await propose(tool, CREATE_ARGS));
    expect(await tool.execute(args as never, toolContext())).toMatchObject({ ok: false });
    expect(calendar.writes).toEqual([]);
  });
});

/** The sport of the mockup, every Monday from Monday 14 December, 18 h – 21 h 30. */
const SPORT_ARGS = {
  title: 'Sport',
  start: '2026-12-14T18:00',
  end: '2026-12-14T21:30',
  allDay: false,
  repeat: { frequency: 'weekly' },
};

describe('the calendar_create_event tool, an event that repeats', () => {
  it('proposes the repetition, the card and the detail saying it in words', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args, proposal } = okOf(await propose(tool, SPORT_ARGS));
    expect(cardOf(proposal)).toMatchObject({
      operation: 'create',
      event: { title: 'Sport', start: '2026-12-14T18:00', end: '2026-12-14T21:30' },
      recurrence: 'Chaque semaine, le lundi · sans fin',
    });
    expect((proposal as { detail: string }).detail).toContain(
      'Répétition : Chaque semaine, le lundi · sans fin.',
    );
    // The settings stay in the arguments, as the model gave them: the panel edits them.
    expect(args['repeat']).toEqual({ frequency: 'weekly' });
  });

  it('reads a repetition left null as none, as models often send it', async () => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    const { proposal } = okOf(await propose(tool, { ...CREATE_ARGS, repeat: null }));
    expect(cardOf(proposal)).not.toHaveProperty('recurrence');
  });

  it('reads the settings the model leaves null as absent', async () => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    const { proposal } = okOf(
      await propose(tool, {
        ...SPORT_ARGS,
        repeat: { frequency: 'weekly', weekdays: null, interval: null, until: null, count: 3 },
      }),
    );
    expect(cardOf(proposal)).toMatchObject({ recurrence: 'Chaque semaine, le lundi · 3 fois' });
  });

  it.each([
    [
      'days on a daily repetition',
      { frequency: 'daily', weekdays: [1] },
      'weekly',
      'La répétition de « Sport » ne tient pas debout : les jours de la semaine ne vont qu’avec « Chaque semaine ».',
    ],
    [
      'an end at a day and after a number',
      { frequency: 'daily', until: '2027-01-01', count: 2 },
      'never both',
      'La répétition de « Sport » ne tient pas debout : elle finit à une date ou après un nombre de fois, pas les deux.',
    ],
    [
      'an end before the start',
      { frequency: 'daily', until: '2026-12-01' },
      'before',
      'La répétition de « Sport » ne tient pas debout : sa fin tombe avant le début de l’événement.',
    ],
    [
      'a start on none of the days',
      { frequency: 'weekly', weekdays: [2] },
      'day of the start',
      'La répétition de « Sport » ne tient pas debout : le premier jour de l’événement doit être l’un des jours choisis.',
    ],
  ])(
    'refuses %s, in words, before anything is read from Google',
    async (_name, repeat, words, owner) => {
      const calendar = new StubCalendar();
      const tool = createCalendarCreateTool({ calendar });
      const refused = await propose(tool, { ...SPORT_ARGS, repeat });
      expect(refused.ok).toBe(false);
      expect(refused.error).toContain(words);
      expect(refused.owner).toBe(owner);
      expect(calendar.periods).toEqual([]);
    },
  );

  it('refuses an event longer than the time between two occurrences', async () => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    const refused = await propose(tool, {
      title: 'Stage',
      start: '2026-12-14',
      end: '2026-12-16',
      allDay: true,
      repeat: { frequency: 'daily' },
    });
    expect(refused).toMatchObject({
      ok: false,
      owner:
        'La répétition de « Stage » ne tient pas debout : l’événement dure plus longtemps que l’écart entre deux répétitions.',
    });
  });

  it.each([
    ['a rule written out', { frequency: 'weekly', rule: 'RRULE:FREQ=WEEKLY' }],
    ['a frequency the tool does not know', { frequency: 'hourly' }],
    ['an interval of zero', { frequency: 'daily', interval: 0 }],
  ])('refuses %s by its schema', async (_name, repeat) => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    await expect(propose(tool, { ...SPORT_ARGS, repeat })).rejects.toThrow();
  });

  it('looks for the overlaps on the first four occurrences, and says their days', async () => {
    const calendar = new StubCalendar().list('perso@exemple.test', [
      event({
        id: 'evt-dentiste',
        summary: 'Dentiste',
        start: { dateTime: '2026-12-21T18:00:00+01:00' },
        end: { dateTime: '2026-12-21T19:00:00+01:00' },
      }),
      // On a Tuesday: no occurrence there.
      event({
        id: 'evt-mardi',
        summary: 'Mardi',
        start: { dateTime: '2026-12-15T18:00:00+01:00' },
        end: { dateTime: '2026-12-15T19:00:00+01:00' },
      }),
      // On the fifth Monday: beyond what the card looks at.
      event({
        id: 'evt-cinquieme',
        summary: 'Cinquième',
        start: { dateTime: '2027-01-11T18:00:00+01:00' },
        end: { dateTime: '2027-01-11T19:00:00+01:00' },
      }),
    ]);
    const tool = createCalendarCreateTool({ calendar });
    const { proposal, note } = okOf(await propose(tool, SPORT_ARGS));
    expect(cardOf(proposal)['overlaps']).toEqual({
      count: 1,
      items: [{ title: 'Dentiste', start: '2026-12-21T18:00', end: '2026-12-21T19:00' }],
    });
    expect((proposal as { detail: string }).detail).toContain(
      'Chevauche : Dentiste (lundi 21 décembre, 18 h–19 h).',
    );
    expect(JSON.stringify(note)).toContain('first 4 occurrences');
    // The four Mondays, on each calendar, each in its own window.
    const starts = new Set(calendar.periods.map(({ period }) => period.timeMin));
    expect([...starts].sort()).toEqual([
      '2026-12-14T17:00:00.000Z',
      '2026-12-21T17:00:00.000Z',
      '2026-12-28T17:00:00.000Z',
      '2027-01-04T17:00:00.000Z',
    ]);
    expect(calendar.periods).toHaveLength(4 * CALENDARS.length);
  });

  it('names as many occurrences as it looked at, when the repetition brings fewer than four', async () => {
    const listed = [
      event({
        id: 'evt-dentiste',
        summary: 'Dentiste',
        start: { dateTime: '2026-12-14T18:00:00+01:00' },
        end: { dateTime: '2026-12-14T19:00:00+01:00' },
      }),
    ];
    const twice = okOf(
      await propose(
        createCalendarCreateTool({
          calendar: new StubCalendar().list('perso@exemple.test', listed),
        }),
        { ...SPORT_ARGS, repeat: { frequency: 'weekly', count: 2 } },
      ),
    );
    expect(JSON.stringify(twice.note)).toContain(
      'The first 2 occurrences of the new event overlap',
    );
    const once = okOf(
      await propose(
        createCalendarCreateTool({
          calendar: new StubCalendar().list('perso@exemple.test', listed),
        }),
        { ...SPORT_ARGS, repeat: { frequency: 'weekly', count: 1 } },
      ),
    );
    expect(JSON.stringify(once.note)).toContain('The new event overlaps');
  });

  it('reads the occurrences one after the other: never more reads at once than calendars', async () => {
    class CountingCalendar extends StubCalendar {
      active = 0;
      most = 0;
      override async listEvents(calendarId: string, period: EventsPeriod): Promise<EventsAnswer> {
        this.active += 1;
        this.most = Math.max(this.most, this.active);
        await Promise.resolve();
        await Promise.resolve();
        this.active -= 1;
        return super.listEvents(calendarId, period);
      }
    }
    const calendar = new CountingCalendar();
    okOf(await propose(createCalendarCreateTool({ calendar }), SPORT_ARGS));
    expect(calendar.periods).toHaveLength(4 * CALENDARS.length);
    expect(calendar.most).toBeLessThanOrEqual(CALENDARS.length);
  });

  it('says the calendars whose overlaps could not be read, never as if they had none', async () => {
    class RefusingCalendar extends StubCalendar {
      override listEvents(calendarId: string, period: EventsPeriod): Promise<EventsAnswer> {
        // A quota refused (403) on the third occurrence of the family calendar.
        if (
          calendarId === 'famille@group.calendar.exemple.test' &&
          period.timeMin === '2026-12-28T17:00:00.000Z'
        ) {
          return Promise.reject(new GoogleError('unavailable', 403));
        }
        return super.listEvents(calendarId, period);
      }
    }
    const { proposal, note } = okOf(
      await propose(createCalendarCreateTool({ calendar: new RefusingCalendar() }), SPORT_ARGS),
    );
    expect(cardOf(proposal)['uncheckedCalendars']).toEqual({ count: 1, names: ['Famille'] });
    expect(cardOf(proposal)).not.toHaveProperty('overlaps');
    expect((proposal as { detail: string }).detail).toContain(
      'Chevauchements non vérifiés dans l’agenda Famille.',
    );
    expect(note).toEqual({
      untrustedUncheckedCalendars:
        'The overlaps could not be read in these calendars: Famille. Say it to the owner.',
    });
  });

  it('names three of the calendars left unread at most, and counts the others', async () => {
    // More calendars than a card names: refused all (a quota), the card still builds.
    const clubs: CalendarInfo[] = Array.from({ length: 24 }, (_, rank) => ({
      id: `club${String(rank + 1)}@group.calendar.exemple.test`,
      name: `Club ${String(rank + 1)}`,
      primary: false,
      accessRole: 'reader',
      timeZone: 'Europe/Paris',
      color: null,
    }));
    class QuotaCalendar extends StubCalendar {
      override listEvents(calendarId: string, period: EventsPeriod): Promise<EventsAnswer> {
        return calendarId.startsWith('club')
          ? Promise.reject(new GoogleError('unavailable', 403))
          : super.listEvents(calendarId, period);
      }
    }
    const { proposal, note } = okOf(
      await propose(
        createCalendarCreateTool({ calendar: new QuotaCalendar([...CALENDARS, ...clubs]) }),
        SPORT_ARGS,
      ),
    );
    const card = cardOf(proposal);
    expect(card['uncheckedCalendars']).toEqual({
      count: 24,
      names: ['Club 1', 'Club 2', 'Club 3'],
    });
    expect(() => calendarCardSchema.parse(card)).not.toThrow();
    expect((proposal as { detail: string }).detail).toContain(
      'Chevauchements non vérifiés dans les agendas Club 1, Club 2, Club 3 et 21 autres.',
    );
    expect(note).toMatchObject({
      untrustedUncheckedCalendars:
        'The overlaps could not be read in these calendars: Club 1, Club 2, Club 3 and 21 ' +
        'others. Say it to the owner.',
    });
  });

  it('keeps the wall hour of the occurrences across the change of clock', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    okOf(
      await propose(tool, {
        ...SPORT_ARGS,
        start: '2027-03-22T18:00',
        end: '2027-03-22T19:00',
        repeat: { frequency: 'weekly', count: 2 },
      }),
    );
    // 18 h in Paris: 17 h UTC in winter, 16 h UTC once the clocks moved forward.
    const starts = new Set(calendar.periods.map(({ period }) => period.timeMin));
    expect([...starts].sort()).toEqual(['2027-03-22T17:00:00.000Z', '2027-03-29T16:00:00.000Z']);
  });

  it('creates the event with the rule the server wrote, in the zone of the calendar', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        ...SPORT_ARGS,
        repeat: { frequency: 'weekly', weekdays: [4, 1], interval: 2, until: '2027-06-30' },
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes[0]?.body).toEqual({
      id: '0123456789ab4cde8f0123456789abcd',
      summary: 'Sport',
      start: { dateTime: '2026-12-14T18:00:00', timeZone: 'Europe/Paris' },
      end: { dateTime: '2026-12-14T21:30:00', timeZone: 'Europe/Paris' },
      recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=MO,TH;UNTIL=20270630T215959Z'],
    });
    // Google brings the occurrences the rule says: Monday and Thursday, every two weeks.
    const created = calendar.events.get('perso@exemple.test/0123456789ab4cde8f0123456789abcd');
    if (created === undefined) throw new Error('Nothing was created.');
    const slots = expandSeries(created, [], {}, false, 'Europe/Paris').slice(0, 4);
    expect(slots.map(({ start }) => start.dateTime)).toEqual([
      '2026-12-14T17:00:00.000Z',
      '2026-12-17T17:00:00.000Z',
      '2026-12-28T17:00:00.000Z',
      '2026-12-31T17:00:00.000Z',
    ]);
  });

  it('creates an all-day event that repeats, its end a day', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        title: 'Marché',
        start: '2026-12-15',
        end: '2026-12-15',
        allDay: true,
        repeat: { frequency: 'monthly', count: 6 },
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes[0]?.body).toMatchObject({
      start: { date: '2026-12-15' },
      end: { date: '2026-12-16' },
      recurrence: ['RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=6'],
    });
  });

  it('creates a plain event without any rule', async () => {
    const calendar = new StubCalendar();
    const tool = createCalendarCreateTool({ calendar });
    const { args } = okOf(await propose(tool, { ...CREATE_ARGS, repeat: null }));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes[0]?.body).not.toHaveProperty('recurrence');
  });
});

import {
  CALENDAR_DELETE_TOOL_NAME,
  CALENDAR_UPDATE_TOOL_NAME,
  createCalendarDeleteTool,
  createCalendarUpdateTool,
} from './calendarWrite.js';

/** The event the tools act on, in the fixed calendar: a dentist appointment of the fixed day. */
const TARGET = event({
  id: 'evt-dentiste',
  summary: 'Dentiste',
  start: { dateTime: '2026-12-08T14:00:00+01:00' },
  end: { dateTime: '2026-12-08T15:00:00+01:00' },
  location: 'Cabinet',
});

/** The model's arguments to change the hour of the fixed event: both ends move together. */
const UPDATE_ARGS = {
  calendar: PERSO,
  eventId: 'evt-dentiste',
  start: '2026-12-08T16:00',
  end: '2026-12-08T17:00',
};

/** The model's arguments to delete the fixed event. */
const DELETE_ARGS = { calendar: PERSO, eventId: 'evt-dentiste' };

/** A client holding the target event, alone in its calendar. */
function targetCalendar(): StubCalendar {
  return new StubCalendar().put(TARGET);
}

/** The server arguments of a proposal of the tools that act on an event. */
function targetArgs(args: Record<string, unknown>): {
  calendarId: string;
  eventId: string;
  etag: string;
  before: Record<string, unknown>;
  series?: { id: string; etag: string; recurrence: string[] };
} {
  return args['google'] as never;
}

describe('the calendar_update_event tool, the card', () => {
  it('is the tool the model calls, and the deletion its own', () => {
    expect(CALENDAR_UPDATE_TOOL_NAME).toBe('calendar_update_event');
    expect(CALENDAR_DELETE_TOOL_NAME).toBe('calendar_delete_event');
  });

  it('reads the event, and builds the card of what changes, its version kept', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const { args, proposal } = okOf(await propose(tool, UPDATE_ARGS));

    expect(proposal).toMatchObject({
      title: "Modifier l'événement : Dentiste",
      detail: expect.stringContaining('14 h') as unknown,
    });
    expect(cardOf(proposal)).toMatchObject({
      operation: 'update',
      event: {
        title: 'Dentiste',
        start: '2026-12-08T16:00',
        end: '2026-12-08T17:00',
        allDay: false,
        calendar: { name: 'Perso', primary: true },
      },
      before: { start: '2026-12-08T14:00', end: '2026-12-08T15:00' },
      timeZone: 'Europe/Paris',
    });
    expect(cardOf(proposal)).not.toHaveProperty('scope');
    const google = targetArgs(args);
    expect(google).toMatchObject({
      calendarId: 'perso@exemple.test',
      eventId: 'evt-dentiste',
      etag: '"1"',
      before: {
        title: 'Dentiste',
        start: '2026-12-08T14:00',
        end: '2026-12-08T15:00',
        allDay: false,
        location: 'Cabinet',
      },
    });
    expect(google).not.toHaveProperty('series');
  });

  it('says the calendars whose overlaps could not be read, as the creation does', async () => {
    const calendar = targetCalendar();
    const listEvents = calendar.listEvents.bind(calendar);
    calendar.listEvents = (calendarId: string, period: EventsPeriod) =>
      calendarId === 'famille@group.calendar.exemple.test'
        ? Promise.reject(new GoogleError('unavailable', 403))
        : listEvents(calendarId, period);
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal, note } = okOf(await propose(tool, UPDATE_ARGS));

    expect(cardOf(proposal)['uncheckedCalendars']).toEqual({ count: 1, names: ['Famille'] });
    expect((proposal as { detail: string }).detail).toContain(
      'Chevauchements non vérifiés dans l’agenda Famille.',
    );
    expect(note).toEqual({
      untrustedUncheckedCalendars:
        'The overlaps could not be read in these calendars: Famille. Say it to the owner.',
    });
  });

  it('names three of the calendars left unread at most, as the creation does', async () => {
    const clubs: CalendarInfo[] = Array.from({ length: 4 }, (_, rank) => ({
      id: `club${String(rank + 1)}@group.calendar.exemple.test`,
      name: `Club ${String(rank + 1)}`,
      primary: false,
      accessRole: 'reader',
      timeZone: 'Europe/Paris',
      color: null,
    }));
    const calendar = new StubCalendar([...CALENDARS, ...clubs]).put(TARGET);
    const listEvents = calendar.listEvents.bind(calendar);
    calendar.listEvents = (calendarId: string, period: EventsPeriod) =>
      calendarId.startsWith('club')
        ? Promise.reject(new GoogleError('unavailable', 403))
        : listEvents(calendarId, period);
    const { proposal } = okOf(await propose(createCalendarUpdateTool({ calendar }), UPDATE_ARGS));

    expect(cardOf(proposal)['uncheckedCalendars']).toEqual({
      count: 4,
      names: ['Club 1', 'Club 2', 'Club 3'],
    });
    expect(() => calendarCardSchema.parse(cardOf(proposal))).not.toThrow();
    expect((proposal as { detail: string }).detail).toContain(
      'Chevauchements non vérifiés dans les agendas Club 1, Club 2, Club 3 et 1 autre.',
    );
  });

  it('keeps the card to the event it was built for: the calendar and the identifier are frozen', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const first = okOf(await propose(tool, UPDATE_ARGS));
    // An edit sends the saved server arguments with what changed in the card: another calendar
    // or another event is refused, the card acting on the event it was built for.
    const refusalOf = async (modelArgs: Record<string, unknown>): Promise<ProposalRefusal> => {
      try {
        await tool.proposal?.({ ...first.args, ...modelArgs }, toolContext());
      } catch (error) {
        if (error instanceof ProposalRefusal) return error;
        throw error;
      }
      throw new Error('Not refused.');
    };
    expect((await refusalOf({ calendar: FAMILLE })).forOwner).toContain('carte');
    expect((await refusalOf({ eventId: 'evt-autre' })).forOwner).toContain('carte');
  });

  it('shows the recurrence of an occurrence, and the scope the card carries', async () => {
    const calendar = targetCalendar();
    calendar.put(
      event({
        id: 'serie-atelier',
        etag: '"7"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00+01:00' },
        end: { dateTime: '2026-12-01T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20261208T130000Z',
        etag: '"8"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-08T14:00:00+01:00' },
        end: { dateTime: '2026-12-08T15:00:00+01:00' },
        recurringEventId: 'serie-atelier',
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args, proposal, note } = okOf(
      await propose(tool, { calendar: PERSO, eventId: 'serie-atelier_20261208T130000Z' }),
    );

    expect(cardOf(proposal)).toMatchObject({
      operation: 'update',
      recurrence: 'Chaque semaine, le mardi',
      scope: 'one',
    });
    const google = targetArgs(args);
    // The cut and its zone are frozen too, whatever the scope: a later « following » would
    // build on them.
    expect(google.series).toEqual({
      id: 'serie-atelier',
      etag: '"7"',
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      cut: '2026-12-08T14:00',
      zone: 'Europe/Paris',
    });
    // No overlap with itself: the whole series is left out of the candidates.
    expect(cardOf(proposal)).not.toHaveProperty('overlaps');
    expect(note).toEqual({});
  });

  it('refuses a scope on what it named: the series itself, or an event that does not repeat', async () => {
    const calendar = targetCalendar();
    calendar.put(
      event({
        id: 'serie-atelier',
        etag: '"7"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00+01:00' },
        end: { dateTime: '2026-12-01T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    expect(
      (await propose(tool, { calendar: PERSO, eventId: 'serie-atelier', scope: 'one' })).ok,
    ).toBe(false);
    expect((await propose(tool, { ...UPDATE_ARGS, scope: 'one' })).ok).toBe(false);
  });

  it('accepts a move of a plain event to a writable calendar', async () => {
    const tool = createCalendarUpdateTool({ calendar: targetCalendar() });
    expect((await propose(tool, { ...UPDATE_ARGS, moveTo: FAMILLE })).ok).toBe(true);
  });

  it('refuses an invitation the owner received', async () => {
    const calendar = targetCalendar().put(
      event({
        id: 'evt-invite',
        summary: 'Réunion',
        self: { organizer: false, responseStatus: 'accepted' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    expect((await propose(tool, { calendar: PERSO, eventId: 'evt-invite' })).ok).toBe(false);
  });

  it('refuses an event that is no longer there, with a message that names nothing', async () => {
    const tool = createCalendarUpdateTool({ calendar: new StubCalendar() });
    const refused = await propose(tool, { calendar: PERSO, eventId: 'evt-dentiste' });
    expect(refused.ok).toBe(false);
    expect(refused.error ?? '').not.toContain('@');
  });

  it('says the agenda is disconnected, or Google down, in two distinct messages', async () => {
    const down = new StubCalendar();
    down.scripted.push('throw-disconnected');
    const disconnected = createCalendarUpdateTool({ calendar: down });
    expect((await propose(disconnected, UPDATE_ARGS)).error).toContain('reconnect');

    const out = new StubCalendar();
    out.scripted.push('throw-outage');
    const unavailable = createCalendarUpdateTool({ calendar: out });
    const outageError = (await propose(unavailable, UPDATE_ARGS)).error ?? '';
    expect(outageError).not.toContain('reconnect');
    expect(outageError).toContain('unavailable');
  });
});

describe('the calendar_delete_event tool, the card', () => {
  it('recalls the event in full, without overlaps nor writable calendars', async () => {
    const tool = createCalendarDeleteTool({ calendar: targetCalendar() });
    const { proposal } = okOf(await propose(tool, DELETE_ARGS));

    expect(proposal).toMatchObject({ title: 'Supprimer « Dentiste » ?' });
    const card = cardOf(proposal);
    expect(card).toMatchObject({
      operation: 'delete',
      event: {
        title: 'Dentiste',
        start: '2026-12-08T14:00',
        end: '2026-12-08T15:00',
        allDay: false,
        location: 'Cabinet',
        calendar: { name: 'Perso', primary: true },
      },
    });
    expect(card).not.toHaveProperty('before');
    expect(card).not.toHaveProperty('overlaps');
    expect(card).not.toHaveProperty('writableCalendars');
  });

  it('offers the scope on an occurrence, and refuses it elsewhere', async () => {
    const calendar = targetCalendar();
    calendar.put(
      event({
        id: 'serie-atelier_20261208T130000Z',
        summary: 'Atelier',
        start: { dateTime: '2026-12-08T14:00:00+01:00' },
        end: { dateTime: '2026-12-08T15:00:00+01:00' },
        recurringEventId: 'serie-atelier',
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00+01:00' },
        end: { dateTime: '2026-12-01T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      }),
    );
    const tool = createCalendarDeleteTool({ calendar });
    const { proposal } = okOf(
      await propose(tool, { calendar: PERSO, eventId: 'serie-atelier_20261208T130000Z' }),
    );
    expect(cardOf(proposal)).toMatchObject({
      recurrence: 'Chaque semaine, le mardi',
      scope: 'one',
    });
    expect(
      (await propose(tool, { calendar: PERSO, eventId: 'serie-atelier', scope: 'following' })).ok,
    ).toBe(false);
  });
});

describe('the calendar_update_event tool, the run', () => {
  it('changes the fields that differ, under the version read, and answers with a link', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, UPDATE_ARGS));
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));

    expect(result).toMatchObject({
      ok: true,
      value: { label: 'Événement modifié', url: expect.any(String) as unknown },
    });
    expect(calendar.writes).toEqual([
      {
        method: 'patch',
        calendarId: 'perso@exemple.test',
        eventId: 'evt-dentiste',
        body: {
          start: { dateTime: '2026-12-08T16:00:00', timeZone: 'Europe/Paris' },
          end: { dateTime: '2026-12-08T17:00:00', timeZone: 'Europe/Paris' },
        },
        ifMatch: '"1"',
      },
    ]);
  });

  it('never sends a reminder, a guest nor a video call, and asks no mail', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, { ...UPDATE_ARGS, description: 'Apporter la carte.' }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(JSON.stringify(calendar.writes)).not.toContain('reminders');
    expect(JSON.stringify(calendar.writes)).not.toContain('attendees');
    expect(JSON.stringify(calendar.writes)).not.toContain('conferenceData');
  });

  it('reads the event back on a 412: it changed elsewhere, or an earlier attempt did it', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, UPDATE_ARGS));
    // The event changed elsewhere since the proposal: the read back says so.
    calendar.scripted.push('conflict');
    expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject({
      ok: false,
      failure: 'changed',
    });
    // An earlier attempt went through and lost its answer: the values are already the ones asked.
    const again = new StubCalendar().put(
      event({
        id: 'evt-dentiste',
        summary: 'Dentiste',
        start: { dateTime: '2026-12-08T16:00:00+01:00' },
        end: { dateTime: '2026-12-08T17:00:00+01:00' },
        location: 'Cabinet',
      }),
    );
    const tool2 = createCalendarUpdateTool({ calendar: again });
    again.scripted.push('conflict');
    expect(await tool2.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject({
      ok: true,
      value: { label: 'Événement modifié' },
    });
    // Nothing was written by either run.
    expect(calendar.writes).toHaveLength(1);
    expect(again.writes).toHaveLength(1);
  });

  it('answers gone when the event is no longer in the calendar', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, UPDATE_ARGS));
    calendar.scripted.push('gone');
    expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject({
      ok: false,
      failure: 'gone',
    });
  });

  it('changes first, then moves the event to the calendar the owner chose', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, { ...UPDATE_ARGS, moveTo: FAMILLE }));
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));

    expect(result).toMatchObject({ ok: true, value: { label: 'Événement modifié' } });
    expect(calendar.writes.map(({ method }) => method)).toEqual(['patch', 'move']);
    expect(calendar.writes[1]).toMatchObject({
      method: 'move',
      calendarId: 'perso@exemple.test',
      eventId: 'evt-dentiste',
      destination: 'famille@group.calendar.exemple.test',
    });
  });

  it('finds the event in the destination calendar, when an earlier attempt moved it already', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, { ...UPDATE_ARGS, moveTo: FAMILLE }));
    calendar.put(
      event({
        id: 'evt-dentiste',
        summary: 'Dentiste',
        start: { dateTime: '2026-12-08T16:00:00+01:00' },
        end: { dateTime: '2026-12-08T17:00:00+01:00' },
        location: 'Cabinet',
      }),
      'famille@group.calendar.exemple.test',
    );
    // The event is found in the destination first, with the values asked: done, nothing written.
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));

    expect(result).toMatchObject({ ok: true, value: { label: 'Événement modifié' } });
    expect(calendar.writes).toEqual([]);
  });

  it('shortens the series first, then creates the new one, for « following »', async () => {
    const calendar = targetCalendar();
    calendar.put(
      event({
        id: 'serie-atelier',
        etag: '"7"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00+01:00' },
        end: { dateTime: '2026-12-01T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20261208T130000Z',
        etag: '"8"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-08T14:00:00+01:00' },
        end: { dateTime: '2026-12-08T15:00:00+01:00' },
        recurringEventId: 'serie-atelier',
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20261215T130000Z',
        summary: 'Atelier',
        start: { dateTime: '2026-12-15T14:00:00+01:00' },
        end: { dateTime: '2026-12-15T15:00:00+01:00' },
        recurringEventId: 'serie-atelier',
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-atelier_20261208T130000Z',
        scope: 'following',
        start: '2026-12-08T16:00',
        end: '2026-12-08T17:00',
      }),
    );
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));

    expect(result).toMatchObject({
      ok: true,
      value: { label: 'Événement modifié', url: expect.any(String) as unknown },
    });
    const methods = calendar.writes.map(({ method }) => method);
    // The proposal read the series once, frozen; the run reads it and carries the two writes out.
    expect(methods).toEqual(['instances', 'instances', 'patch', 'insert']);
    // The series is cut just before the occurrence, its own version protecting it.
    expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
      eventId: 'serie-atelier',
      ifMatch: '"7"',
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z'] },
    });
    // The new series carries the rules of the old one, and the identifier of the action.
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: {
        id: '0123456789ab4cde8f0123456789abcd',
        summary: 'Atelier',
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      },
    });
  });

  it('finds the new series of a « following » an earlier attempt created, and writes nothing', async () => {
    const calendar = targetCalendar();
    calendar.put(
      event({
        id: 'serie-atelier',
        etag: '"9"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00+01:00' },
        end: { dateTime: '2026-12-01T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20261208T130000Z',
        etag: '"8"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-08T14:00:00+01:00' },
        end: { dateTime: '2026-12-08T15:00:00+01:00' },
        recurringEventId: 'serie-atelier',
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-atelier_20261208T130000Z',
        scope: 'following',
        start: '2026-12-08T16:00',
        end: '2026-12-08T17:00',
      }),
    );
    // The earlier attempt cut the series and created the new one: every occurrence from the one
    // replaced on is gone with the cut, and the identifier of the new series is taken.
    calendar.put(
      event({
        id: '0123456789ab4cde8f0123456789abcd',
        summary: 'Atelier',
        start: { dateTime: '2026-12-08T16:00:00+01:00' },
        end: { dateTime: '2026-12-08T17:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      }),
    );
    calendar.events.delete('perso@exemple.test/serie-atelier_20261208T130000Z');
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));

    expect(result).toMatchObject({ ok: true, value: { label: 'Événement modifié' } });
    // Nothing was written: the occurrences of the series listed, then the new one read back.
    expect(calendar.writes.map(({ method }) => method)).toEqual([
      'instances',
      'instances',
      'insert',
    ]);
  });
});

describe('the calendar_delete_event tool, the run', () => {
  it('deletes the event under its version, and answers without a link', async () => {
    const calendar = targetCalendar();
    const tool = createCalendarDeleteTool({ calendar });
    const { args } = okOf(await propose(tool, DELETE_ARGS));
    const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));

    expect(result).toEqual({ ok: true, value: { label: 'Événement supprimé' } });
    expect(calendar.writes).toEqual([
      {
        method: 'delete',
        calendarId: 'perso@exemple.test',
        eventId: 'evt-dentiste',
        ifMatch: '"1"',
      },
    ]);
  });

  it('answers done when the event is already gone, 404 as 410, and changed on a 412', async () => {
    const tool = createCalendarDeleteTool({ calendar: targetCalendar() });
    const { args } = okOf(await propose(tool, DELETE_ARGS));
    for (const scripted of ['gone', 'gone-forever'] as const) {
      const calendar = targetCalendar();
      calendar.scripted.push(scripted);
      const failing = createCalendarDeleteTool({ calendar });
      expect(await failing.execute(args as never, toolContext({ actionId: ACTION_ID }))).toEqual({
        ok: true,
        value: { label: 'Événement supprimé' },
      });
    }
    const calendar = targetCalendar();
    calendar.scripted.push('conflict');
    const changed = createCalendarDeleteTool({ calendar });
    expect(
      await changed.execute(args as never, toolContext({ actionId: ACTION_ID })),
    ).toMatchObject({ ok: false, failure: 'changed' });
  });

  it('shortens the series for « following », and finishes an attempt cut short', async () => {
    const calendar = targetCalendar();
    calendar.put(
      event({
        id: 'serie-atelier',
        etag: '"7"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00+01:00' },
        end: { dateTime: '2026-12-01T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20261208T130000Z',
        etag: '"8"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-08T14:00:00+01:00' },
        end: { dateTime: '2026-12-08T15:00:00+01:00' },
        recurringEventId: 'serie-atelier',
      }),
    );
    const tool = createCalendarDeleteTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-atelier_20261208T130000Z',
        scope: 'following',
      }),
    );
    expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toEqual({
      ok: true,
      value: { label: 'Événement supprimé' },
    });
    expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
      eventId: 'serie-atelier',
      ifMatch: '"7"',
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z'] },
    });

    // An attempt that already cut the series: the run reads it and finishes without writing.
    const cut = targetCalendar();
    cut.put(
      event({
        id: 'serie-atelier',
        etag: '"9"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00+01:00' },
        end: { dateTime: '2026-12-01T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T125959Z'],
      }),
    );
    // The occurrence the action removed is gone with the cut: the run finishes without writing.
    const again = createCalendarDeleteTool({ calendar: cut });
    expect(await again.execute(args as never, toolContext({ actionId: ACTION_ID }))).toEqual({
      ok: true,
      value: { label: 'Événement supprimé' },
    });
    // Nothing was written: the series was read, its occurrences listed, and the cut was there.
    expect(cut.writes.map(({ method }) => method)).toEqual(['instances']);
  });

  it('never runs without an action to carry out', async () => {
    const tool = createCalendarDeleteTool({ calendar: targetCalendar() });
    const { args } = okOf(await propose(tool, DELETE_ARGS));
    expect(await tool.execute(args as never, toolContext())).toMatchObject({ ok: false });
  });
});

/**
 * The cases the relectures of the pull request brought back: the reasons of the card during the
 * run, the values Google holds bounded, the texts the owner reads, and the deadline of the run.
 */
describe('the tools of the calendar, the cases seen again', () => {
  /** Overrides one method of the stub, typed as the client has it. */
  function override<K extends keyof WritableCalendarClient>(
    calendar: StubCalendar,
    method: K,
    given: WritableCalendarClient[K],
  ): void {
    (calendar as unknown as Record<string, unknown>)[method] = given;
  }

  /** An occurrence of the fixed series, and the series itself, in the stub. */
  function seriesCalendar(): StubCalendar {
    const calendar = targetCalendar();
    calendar.put(
      event({
        id: 'serie-atelier',
        etag: '"7"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00+01:00' },
        end: { dateTime: '2026-12-01T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20261208T130000Z',
        etag: '"8"',
        summary: 'Atelier',
        start: { dateTime: '2026-12-08T14:00:00+01:00' },
        end: { dateTime: '2026-12-08T15:00:00+01:00' },
        recurringEventId: 'serie-atelier',
      }),
    );
    return calendar;
  }

  /** The model's arguments to change the fixed occurrence of the series, « following ». */
  const FOLLOWING_ARGS = {
    calendar: PERSO,
    eventId: 'serie-atelier_20261208T130000Z',
    scope: 'following' as const,
    start: '2026-12-08T16:00',
    end: '2026-12-08T17:00',
  };

  describe('the proposal, what Google holds', () => {
    it('refuses an event Google cancelled, in a change as in a deletion', async () => {
      const cancelled = new StubCalendar().put(event({ status: 'cancelled' }));
      const update = createCalendarUpdateTool({ calendar: cancelled });
      const refusedUpdate = await propose(update, UPDATE_ARGS);
      expect(refusedUpdate).toMatchObject({ ok: false });
      expect(refusedUpdate.error ?? '').not.toContain('@');
      const deletion = createCalendarDeleteTool({ calendar: cancelled });
      const refusedDeletion = await propose(deletion, DELETE_ARGS);
      expect(refusedDeletion).toMatchObject({ ok: false });
    });

    it('bounds the values Google holds, so that the card stays within its lengths', async () => {
      const calendar = new StubCalendar().put(
        event({
          summary: 'x'.repeat(150),
          location: 'y'.repeat(250),
          description: 'z'.repeat(2500),
        }),
      );
      const tool = createCalendarUpdateTool({ calendar });
      const { proposal } = okOf(
        await propose(tool, { ...UPDATE_ARGS, title: 'Autre', location: '', description: '' }),
      );
      const before = cardOf(proposal)['before'] as {
        title?: string;
        location?: string;
        description?: string;
      };
      expect(before.title).toHaveLength(120);
      expect(before.location).toHaveLength(200);
      expect(before.description).toHaveLength(2000);
    });

    it('refuses a changeable title with hidden characters', async () => {
      const tool = createCalendarUpdateTool({ calendar: targetCalendar() });
      await expect(propose(tool, { ...UPDATE_ARGS, title: 'Garagiste\u202E' })).rejects.toThrow(
        /hidden/,
      );
      // An event always keeps a title: an empty one is refused, not a clearing.
      await expect(propose(tool, { ...UPDATE_ARGS, title: '' })).rejects.toThrow(/visible/);
    });

    it('bounds the changeable title in code points, like the app counts them', async () => {
      const tool = createCalendarUpdateTool({ calendar: targetCalendar() });
      // Sixty-one emoji are sixty-one code points, a hundred and twenty-two UTF-16 units: the
      // panel of the app lets them through, so the server does, though a hundred and twenty
      // UTF-16 units alone would refuse them. A hundred and twenty-one emoji are one too many.
      await expect(
        propose(tool, { ...UPDATE_ARGS, title: '\u{1F600}'.repeat(61) }),
      ).resolves.toBeDefined();
      await expect(
        propose(tool, { ...UPDATE_ARGS, title: '\u{1F600}'.repeat(121) }),
      ).rejects.toThrow();
    });

    it('refuses to move one occurrence of a series to another calendar', async () => {
      const tool = createCalendarUpdateTool({ calendar: seriesCalendar() });
      const refused = await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-atelier_20261208T130000Z',
        scope: 'one',
        moveTo: FAMILLE,
        start: '2026-12-08T16:00',
        end: '2026-12-08T17:00',
      });
      expect(refused).toMatchObject({
        ok: false,
        error: expect.stringContaining('occurrence') as unknown,
      });
    });

    it('refuses the proposal when Google cannot be reached to list the overlaps', async () => {
      const calendar = dayCalendar();
      (calendar as { listEvents: WritableCalendarClient['listEvents'] }).listEvents =
        (): Promise<EventsAnswer> => Promise.reject(new GoogleError('unavailable'));
      const tool = createCalendarCreateTool({ calendar });
      const refused = await propose(tool, CREATE_ARGS);
      expect(refused).toEqual({ ok: false, error: CALENDAR_WRITE_UNAVAILABLE });
    });

    it('cites the overlaps, the ones beyond three counted as « autres »', async () => {
      const calendar = new StubCalendar().list(
        'perso@exemple.test',
        ['Un', 'Deux', 'Trois', 'Quatre', 'Cinq'].map((summary) =>
          event({
            id: `evt-${summary.toLowerCase()}`,
            summary,
            start: { dateTime: '2026-12-08T14:00:00+01:00' },
            end: { dateTime: '2026-12-08T16:00:00+01:00' },
          }),
        ),
      );
      const tool = createCalendarCreateTool({ calendar });
      const { proposal } = okOf(await propose(tool, CREATE_ARGS));
      const detail = (proposal as { detail: string }).detail;
      expect(detail).toContain('Chevauche :');
      expect(detail).toContain(' et 2 autres.');
    });

    it('says the whole days of a creation over several days', async () => {
      const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
      const { proposal } = okOf(
        await propose(tool, {
          title: 'Absence',
          start: '2026-12-08',
          end: '2026-12-10',
          allDay: true,
        }),
      );
      // The period is said once, not twice on the same line.
      expect((proposal as { detail: string }).detail).toBe(
        'Créer « Absence » du mardi 8 décembre au jeudi 10 décembre, toute la journée ' +
          '(agenda Perso).',
      );
    });
  });

  describe('the card of a change or a deletion', () => {
    it('warns of the cut in two writes on a « following » change, and on that one alone', async () => {
      const update = createCalendarUpdateTool({ calendar: seriesCalendar() });
      const { proposal } = okOf(await propose(update, FOLLOWING_ARGS));
      expect((proposal as { detail: string }).detail).toContain('entre les deux écritures');
      const deletion = createCalendarDeleteTool({ calendar: seriesCalendar() });
      const refused = await propose(deletion, {
        calendar: PERSO,
        eventId: 'serie-atelier_20261208T130000Z',
        scope: 'following',
      });
      const { proposal: deleted } = okOf(refused);
      expect((deleted as { detail: string }).detail).not.toContain('entre les deux écritures');
    });

    it('says the place is removed, and sends the empty place Google clears', async () => {
      const calendar = targetCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { proposal, args } = okOf(await propose(tool, { ...UPDATE_ARGS, location: '' }));
      expect((proposal as { detail: string }).detail).toContain('le lieu est retiré');
      await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
      expect(calendar.writes[0]?.body).toMatchObject({ location: '' });
    });

    it('changes an all-day event into a timed one, the fields of the other kind cleared', async () => {
      const calendar = new StubCalendar().put(
        event({
          id: 'evt-journee',
          summary: 'Absence',
          start: { date: '2026-12-08' },
          end: { date: '2026-12-09' },
        }),
      );
      const tool = createCalendarUpdateTool({ calendar });
      const { proposal, args } = okOf(
        await propose(tool, {
          calendar: PERSO,
          eventId: 'evt-journee',
          start: '2026-12-08T09:00',
          end: '2026-12-08T10:00',
          allDay: false,
        }),
      );
      expect((proposal as { detail: string }).detail).toContain(
        "l'horaire passe de toute la journée à 09 h–10 h",
      );
      await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
      expect(calendar.writes[0]?.body).toEqual({
        start: { dateTime: '2026-12-08T09:00:00', timeZone: 'Europe/Paris', date: null },
        end: { dateTime: '2026-12-08T10:00:00', timeZone: 'Europe/Paris', date: null },
      });
    });

    it('keeps the whole days of an all-day event, the end the last day included', async () => {
      const calendar = new StubCalendar().put(
        event({
          id: 'evt-journee',
          summary: 'Absence',
          start: { date: '2026-12-08' },
          end: { date: '2026-12-09' },
        }),
      );
      const tool = createCalendarUpdateTool({ calendar });
      const { proposal } = okOf(
        await propose(tool, {
          calendar: PERSO,
          eventId: 'evt-journee',
          start: '2026-12-08',
          end: '2026-12-10',
          allDay: true,
        }),
      );
      expect((proposal as { detail: string }).detail).toContain(
        'du mardi 8 décembre au jeudi 10 décembre',
      );
    });
  });

  describe('the run, the reasons of the card', () => {
    it('says Google is down when the look-up in the destination calendar fails', async () => {
      const calendar = targetCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, { ...UPDATE_ARGS, moveTo: FAMILLE }));
      calendar.scripted.push('throw-outage');
      expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject(
        {
          ok: false,
          failure: 'outage',
          outage: true,
        },
      );
      // Nothing was written: the run stopped before the change itself.
      expect(calendar.writes).toEqual([]);
    });

    it('says Google is down when the read back after a 412 fails', async () => {
      const calendar = targetCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, UPDATE_ARGS));
      calendar.scripted.push('conflict', 'throw-outage');
      expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject(
        {
          ok: false,
          failure: 'outage',
          outage: true,
        },
      );
    });

    it('says the agenda is disconnected when the series cannot be read', async () => {
      const calendar = seriesCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, FOLLOWING_ARGS));
      calendar.scripted.push('throw-disconnected');
      expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject(
        {
          ok: false,
          failure: 'disconnected',
        },
      );
      // The proposal read the series once (the cut frozen); the run read it again and stopped.
      expect(calendar.writes.map(({ method }) => method)).toEqual(['instances']);
    });

    it('says the change is in place when the move alone is refused, with no reason to reopen', async () => {
      const calendar = targetCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, { ...UPDATE_ARGS, moveTo: FAMILLE }));
      // The change goes through, and the move alone is refused: the event changed elsewhere
      // after it. « Revoir » would reopen an action half done, which no reason may invite.
      calendar.scripted.push(undefined, undefined, 'conflict');
      const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
      expect(result).toMatchObject({ ok: false, error: expect.any(String) as unknown });
      expect(result).not.toHaveProperty('failure');
    });

    it('says Google is down when the look-up after a refused move fails', async () => {
      const calendar = targetCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, { ...UPDATE_ARGS, moveTo: FAMILLE }));
      calendar.scripted.push(undefined, undefined, 'gone', 'throw-outage');
      expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject(
        {
          ok: false,
          failure: 'outage',
          outage: true,
        },
      );
    });

    it('cuts the series at the hour the rule gave the occurrence, not the one it was moved to', async () => {
      const calendar = seriesCalendar();
      calendar.put(
        event({
          id: 'serie-atelier_20261208T130000Z',
          etag: '"8"',
          summary: 'Atelier',
          start: { dateTime: '2026-12-08T14:00:00+01:00' },
          end: { dateTime: '2026-12-08T15:00:00+01:00' },
          recurringEventId: 'serie-atelier',
          originalStartTime: { dateTime: '2026-12-08T09:00:00+01:00' },
        }),
      );
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, FOLLOWING_ARGS));
      await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
      expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
        eventId: 'serie-atelier',
        body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261208T075959Z'] },
      });
    });

    it('stops at the deadline of the execution, the run answered as an outage', async () => {
      const calendar = targetCalendar();
      override(
        calendar,
        'patchEvent',
        (
          _calendarId: string,
          _eventId: string,
          _patch: unknown,
          _guard: unknown,
          signal: AbortSignal,
        ) =>
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                reject(new Error('Interrompu.'));
              },
              { once: true },
            );
          }),
      );
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, UPDATE_ARGS));
      const timers = manualTimers();
      const run = tool.execute(args as never, toolContext({ actionId: ACTION_ID, timers }));
      timers.advance(25_000);
      expect(await run).toMatchObject({ ok: false, failure: 'outage', outage: true });
      // The timer of the deadline is cleared, whatever the way the run ended.
      expect(timers.pending()).toBe(0);
    });
  });

  describe('the run, an action half done', () => {
    it('says a « following » change is half done when the series was cut and the new one failed', async () => {
      const calendar = seriesCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, FOLLOWING_ARGS));
      // The cut goes through, the creation of the new series breaks down: the old series is
      // already shortened in Google, the retry will only have to create the new one.
      calendar.scripted.push(undefined, undefined, 'throw-outage');
      expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject(
        {
          ok: false,
          failure: 'outage',
          outage: true,
          halfDone: true,
        },
      );
      // The proposal read the series once, frozen; the run reads it again, cuts it, and fails.
      expect(calendar.writes.map(({ method }) => method)).toEqual([
        'instances',
        'instances',
        'patch',
        'insert',
      ]);
    });

    it('says nothing is half done while the cut itself failed', async () => {
      const calendar = seriesCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, FOLLOWING_ARGS));
      calendar.scripted.push(undefined, 'throw-outage');
      const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
      expect(result).toMatchObject({ ok: false, failure: 'outage', outage: true });
      expect(result).not.toHaveProperty('halfDone');
    });

    it('carries the flag through a GoogleError thrown after the cut', async () => {
      const calendar = seriesCalendar();
      const tool = createCalendarUpdateTool({ calendar });
      const { args } = okOf(await propose(tool, FOLLOWING_ARGS));
      // The insert answers 409 (the new series of an earlier attempt is there), and reading it
      // back breaks down: the run ends in a GoogleError, which the run turns into its reason.
      calendar.put(
        event({
          id: '0123456789ab4cde8f0123456789abcd',
          summary: 'Atelier',
          start: { dateTime: '2026-12-08T16:00:00+01:00' },
          end: { dateTime: '2026-12-08T17:00:00+01:00' },
        }),
      );
      calendar.scripted.push(undefined, undefined, 'throw-outage');
      expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject(
        { ok: false, failure: 'outage', outage: true, halfDone: true },
      );
    });

    it('never says a deletion is half done: its cut is all there is to it', async () => {
      const calendar = seriesCalendar();
      const tool = createCalendarDeleteTool({ calendar });
      const { args } = okOf(
        await propose(tool, {
          calendar: PERSO,
          eventId: 'serie-atelier_20261208T130000Z',
          scope: 'following',
        }),
      );
      calendar.scripted.push(undefined, 'throw-outage');
      const result = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
      expect(result).toMatchObject({ ok: false, failure: 'outage', outage: true });
      expect(result).not.toHaveProperty('halfDone');
    });
  });
});

describe('the tools of the calendar, a series continued in Google', () => {
  /** The master of the fixed series: the Tuesdays of 14 h, from October 27 on. */
  function master(recurrence: string[]): CalendarEvent {
    return event({
      id: 'serie-atelier',
      etag: '"7"',
      summary: 'Atelier',
      start: { dateTime: '2026-10-27T14:00:00+01:00' },
      end: { dateTime: '2026-10-27T15:00:00+01:00' },
      recurrence,
    });
  }

  /** An occurrence of the series, as the instances read them: the hour the rule gave it. */
  function occurrence(day: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return event({
      id: `serie-atelier_${day.replaceAll('-', '')}T130000Z`,
      summary: 'Atelier',
      start: { dateTime: `${day}T14:00:00+01:00` },
      end: { dateTime: `${day}T15:00:00+01:00` },
      recurringEventId: 'serie-atelier',
      originalStartTime: { dateTime: `${day}T14:00:00+01:00` },
      ...overrides,
    });
  }

  /** The model's arguments to carry one occurrence over on all the following. */
  function followingArgs(day: string): Record<string, unknown> {
    return {
      calendar: PERSO,
      eventId: `serie-atelier_${day.replaceAll('-', '')}T130000Z`,
      scope: 'following',
      start: `${day}T16:00`,
      end: `${day}T17:00`,
    };
  }

  function setup(recurrence: string[], ...occurrences: CalendarEvent[]): StubCalendar {
    const calendar = targetCalendar().put(master(recurrence));
    for (const one of occurrences) calendar.put(one);
    return calendar;
  }

  it('ends the new series on the day of the last original occurrence, the COUNT read once at the proposal', async () => {
    // Ten Tuesdays from October 27 on: the action acts on the sixth (December 1), the last one
    // stands on December 29.
    const calendar = setup(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'], occurrence('2026-12-01'));
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
      eventId: 'serie-atelier',
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261201T125959Z'] },
    });
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z'] },
    });
    // The new series really ends there: its last occurrence stands on December 29.
    const kept = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(kept.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-12-01T15:00:00.000Z',
      '2026-12-08T15:00:00.000Z',
      '2026-12-15T15:00:00.000Z',
      '2026-12-22T15:00:00.000Z',
      '2026-12-29T15:00:00.000Z',
    ]);
  });

  it('ends the new series the same when an occurrence was deleted, the deleted one read too', async () => {
    // The second Tuesday (November 3) was deleted, « only this one »: a cancelled instance,
    // without any EXDATE. The instances read with the deleted ones still end on December 29.
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'],
      occurrence('2026-12-01'),
      occurrence('2026-11-03', { status: 'cancelled' }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z'] },
    });
  });

  it('keeps the EXDATE of the old series, and drops the ones before the cut from the new one', async () => {
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10', 'EXDATE;TZID=Europe/Paris:20261103T140000'],
      occurrence('2026-12-01'),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
      body: {
        recurrence: [
          'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261201T125959Z',
          'EXDATE;TZID=Europe/Paris:20261103T140000',
        ],
      },
    });
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z'] },
    });
  });

  it('keeps the UNTIL a series that ended at a date already had', async () => {
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z'],
      occurrence('2026-12-01'),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z'] },
    });
  });

  it('leaves a series without end without any bound', async () => {
    const calendar = setup(['RRULE:FREQ=WEEKLY;BYDAY=TU'], occurrence('2026-12-01'));
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'] },
    });
  });

  it('cuts a moved occurrence at the hour the rule gave it, and loses no occurrence at the end', async () => {
    // The occurrence of the fixed day was moved from 14 h to 16 h: the cut follows the hour the
    // rule gave it, and the last original occurrence (December 29, at 14 h) bounds the new one.
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'],
      occurrence('2026-12-01', {
        start: { dateTime: '2026-12-01T16:00:00+01:00' },
        end: { dateTime: '2026-12-01T17:00:00+01:00' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261201T125959Z'] },
    });
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z'] },
    });
  });

  it('keeps the last occurrence of an all-day series the COUNT bounded', async () => {
    // Five days from December 6 on: the action acts on the third (December 8), the last one is
    // December 10. The new series keeps the day, whatever the hour a change may bring.
    const calendar = targetCalendar().put(
      event({
        id: 'serie-absence',
        etag: '"7"',
        summary: 'Absence',
        start: { date: '2026-12-06' },
        end: { date: '2026-12-07' },
        recurrence: ['RRULE:FREQ=DAILY;COUNT=5'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-absence_20261208',
        summary: 'Absence',
        start: { date: '2026-12-08' },
        end: { date: '2026-12-09' },
        recurringEventId: 'serie-absence',
        originalStartTime: { date: '2026-12-08' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-absence_20261208',
        scope: 'following',
        start: '2026-12-08',
        end: '2026-12-08',
        allDay: true,
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261207'] },
    });
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: { recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261210'] },
    });
    const kept = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(kept.events.map(({ start }) => start.date)).toEqual([
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
    ]);
  });

  it('moves the RDATE entries from the cut on to the new series, in both their forms, without any duplicate', async () => {
    const calendar = setup(
      [
        'RRULE:FREQ=WEEKLY;BYDAY=TU',
        'RDATE:20261125,20270105',
        'RDATE;TZID=Europe/Paris:20261126T140000,20270106T140000',
      ],
      occurrence('2026-12-01'),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
      body: {
        recurrence: [
          'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261201T125959Z',
          'RDATE:20261125',
          'RDATE;TZID=Europe/Paris:20261126T140000',
        ],
      },
    });
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: {
        recurrence: [
          'RRULE:FREQ=WEEKLY;BYDAY=TU',
          'RDATE:20270105',
          'RDATE;TZID=Europe/Paris:20270106T140000',
        ],
      },
    });
  });

  it('rebuilds the very same new series when a first attempt was cut short between the writes', async () => {
    const calendar = setup(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'], occurrence('2026-12-01'));
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    // The series is cut, and the answer of the creation is lost: the action fails.
    calendar.scripted.push(undefined, undefined, 'throw-outage');
    expect(await tool.execute(args as never, toolContext({ actionId: ACTION_ID }))).toMatchObject({
      ok: false,
      failure: 'outage',
    });
    const first = calendar.writes.find(({ method }) => method === 'insert')?.body;
    // The next attempt finds the cut in place and creates the new series again, the same.
    const again = await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(again).toMatchObject({ ok: true, value: { label: 'Événement modifié' } });
    const inserts = calendar.writes.filter(({ method }) => method === 'insert');
    expect(inserts).toHaveLength(2);
    expect(inserts[1]?.body).toEqual(first);
  });

  it('says the whole days of an all-day event it deletes, the last one named', async () => {
    const calendar = new StubCalendar().put(
      event({
        id: 'evt-journee',
        summary: 'Absence',
        start: { date: '2026-12-08' },
        end: { date: '2026-12-11' },
      }),
    );
    const tool = createCalendarDeleteTool({ calendar });
    const { proposal } = okOf(await propose(tool, { calendar: PERSO, eventId: 'evt-journee' }));
    expect((proposal as { detail: string }).detail).toBe(
      'Supprimer « Absence » du mardi 8 décembre au jeudi 10 décembre, toute la journée ' +
        '(agenda Perso).',
    );
  });
});

describe('the tools of the calendar, a series continued, the cases seen again', () => {
  /** The master of the fixed series: the Tuesdays of 14 h, from October 27 on. */
  function master(recurrence: string[], overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return event({
      id: 'serie-atelier',
      etag: '"7"',
      summary: 'Atelier',
      start: { dateTime: '2026-10-27T14:00:00+01:00' },
      end: { dateTime: '2026-10-27T15:00:00+01:00' },
      recurrence,
      ...overrides,
    });
  }

  /** An occurrence of the series, as the instances read them: the hour the rule gave it. */
  function occurrence(day: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return event({
      id: `serie-atelier_${day.replaceAll('-', '')}T130000Z`,
      summary: 'Atelier',
      start: { dateTime: `${day}T14:00:00+01:00` },
      end: { dateTime: `${day}T15:00:00+01:00` },
      recurringEventId: 'serie-atelier',
      originalStartTime: { dateTime: `${day}T14:00:00+01:00` },
      ...overrides,
    });
  }

  /** The model's arguments to carry one occurrence over on all the following. */
  function followingArgs(day: string): Record<string, unknown> {
    return {
      calendar: PERSO,
      eventId: `serie-atelier_${day.replaceAll('-', '')}T130000Z`,
      scope: 'following',
      start: `${day}T16:00`,
      end: `${day}T17:00`,
    };
  }

  function setup(recurrence: string[], ...occurrences: CalendarEvent[]): StubCalendar {
    const calendar = targetCalendar().put(master(recurrence));
    for (const one of occurrences) calendar.put(one);
    return calendar;
  }

  /** The patch on the series, and the creation of the new one, of a run. */
  function writesOf(calendar: StubCalendar): { cut?: unknown; made?: unknown } {
    return {
      cut: calendar.writes.find(({ method }) => method === 'patch')?.body,
      made: calendar.writes.find(({ method }) => method === 'insert')?.body,
    };
  }

  it('reads the occurrences from the occurrence on, the deleted ones in, and bounds a COUNT of four hundred', async () => {
    // Four hundred days from October 27: the action acts on the fifth (October 31), the last
    // one stands on November 30 of the next year. The read starts at the occurrence, or a
    // bound read from the whole series could fall before it.
    const calendar = setup(['RRULE:FREQ=DAILY;COUNT=400'], occurrence('2026-10-31'));
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-10-31')));
    const reads = calendar.writes.filter(({ method }) => method === 'instances');
    expect(reads).toHaveLength(1);
    expect(reads[0]?.window).toMatchObject({
      timeMin: '2026-10-31T12:59:59.000Z',
      showDeleted: true,
    });
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { cut, made } = writesOf(calendar);
    expect(cut).toMatchObject({
      recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261031T125959Z'],
    });
    expect(made).toMatchObject({
      recurrence: ['RRULE:FREQ=DAILY;UNTIL=20271130T225959Z'],
    });
  });

  it('refuses a series the read cannot bound whole', async () => {
    // More occurrences than the read follows (730 over two years): nothing is proposed, rather
    // than a series cut short of its end.
    const calendar = setup(['RRULE:FREQ=DAILY;COUNT=8000'], occurrence('2026-12-01'));
    const tool = createCalendarUpdateTool({ calendar });
    const refused = await propose(tool, followingArgs('2026-12-01'));
    expect(refused).toMatchObject({ ok: false });
    expect(refused.error ?? '').toContain('730');
    expect((refused.error ?? '').length).toBeGreaterThan(0);
  });

  it('excludes the occurrences cancelled from the cut on from the new series', async () => {
    // The second Tuesday after the occurrence was deleted, « only this one »: a cancelled
    // exception, without any EXDATE. The new series excludes it, and the deleted hour stays
    // free.
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'],
      occurrence('2026-12-01'),
      occurrence('2026-12-08', { status: 'cancelled' }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z', 'EXDATE:20261208T150000Z'],
    });
    // The new series really skips it, the way Google would expand it.
    const kept = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(kept.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-12-01T15:00:00.000Z',
      '2026-12-15T15:00:00.000Z',
      '2026-12-22T15:00:00.000Z',
      '2026-12-29T15:00:00.000Z',
    ]);
  });

  it('bounds the series even when its last occurrence was the one cancelled', async () => {
    // The last Tuesday (December 29) was deleted: the COUNT counted it, the bound stays on its
    // day, and its EXDATE keeps it from coming back.
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'],
      occurrence('2026-12-01'),
      occurrence('2026-12-29', { status: 'cancelled' }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261229T225959Z', 'EXDATE:20261229T150000Z'],
    });
    const kept = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(kept.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-12-01T15:00:00.000Z',
      '2026-12-08T15:00:00.000Z',
      '2026-12-15T15:00:00.000Z',
      '2026-12-22T15:00:00.000Z',
    ]);
  });

  it('says on the card that the occurrences changed apart take the settings of the series back', async () => {
    // The occurrence of December 15 was moved to 18 h: the new series brings its slot back at
    // the schedule of the series, and the card says so before the owner decides.
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'],
      occurrence('2026-12-01'),
      occurrence('2026-12-15', {
        start: { dateTime: '2026-12-15T18:00:00+01:00' },
        end: { dateTime: '2026-12-15T19:00:00+01:00' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal } = okOf(await propose(tool, followingArgs('2026-12-01')));
    expect((proposal as { detail: string }).detail).toContain(
      'Les occurrences modifiées à part après cette date reprendront les réglages de la série.',
    );
    // An occurrence only renamed, its hour kept: changed apart all the same, the card says it.
    const renamed = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'],
      occurrence('2026-12-01'),
      occurrence('2026-12-15', { summary: 'Atelier spécial' }),
    );
    const renamedTool = createCalendarUpdateTool({ calendar: renamed });
    const renamedProposal = okOf(await propose(renamedTool, followingArgs('2026-12-01'))).proposal;
    expect((renamedProposal as { detail: string }).detail).toContain('reprendront');
    // A series without any occurrence changed apart says nothing of it.
    const plain = setup(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'], occurrence('2026-12-01'));
    const plainTool = createCalendarUpdateTool({ calendar: plain });
    const plainProposal = okOf(await propose(plainTool, followingArgs('2026-12-01'))).proposal;
    expect((plainProposal as { detail: string }).detail).not.toContain('reprendront');
  });

  it('leaves the whole of the series standing: the old one, the new one, nothing twice, nothing lost', async () => {
    const calendar = setup(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'], occurrence('2026-12-01'));
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-12-01')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const old = await calendar.instances('perso@exemple.test', 'serie-atelier', {
      showDeleted: true,
    });
    const made = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    // The ten occurrences of the rule: five the old series keeps, five the new one brings, at
    // the new hour, and not one twice.
    expect(old.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-10-27T13:00:00.000Z',
      '2026-11-03T13:00:00.000Z',
      '2026-11-10T13:00:00.000Z',
      '2026-11-17T13:00:00.000Z',
      '2026-11-24T13:00:00.000Z',
    ]);
    expect(made.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-12-01T15:00:00.000Z',
      '2026-12-08T15:00:00.000Z',
      '2026-12-15T15:00:00.000Z',
      '2026-12-22T15:00:00.000Z',
      '2026-12-29T15:00:00.000Z',
    ]);
  });

  it('reads the series in its own time zone, the one its master carries', async () => {
    // The series lives in New York: its cut and its bound follow its own wall times, not the
    // ones of the calendar the card is written in.
    const calendar = targetCalendar().put(
      master(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'], {
        start: { dateTime: '2026-10-27T14:00:00', timeZone: 'America/New_York' },
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20261201T190000Z',
        summary: 'Atelier',
        start: { dateTime: '2026-12-01T14:00:00', timeZone: 'America/New_York' },
        end: { dateTime: '2026-12-01T15:00:00', timeZone: 'America/New_York' },
        recurringEventId: 'serie-atelier',
        originalStartTime: { dateTime: '2026-12-01T14:00:00', timeZone: 'America/New_York' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-atelier_20261201T190000Z',
        scope: 'following',
        start: '2026-12-01T16:00',
        end: '2026-12-01T17:00',
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { cut } = writesOf(calendar);
    // 14 h in New York is 19 h UTC in December: the cut stands one second before it.
    expect(cut).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261201T185959Z'],
    });
  });

  it('refuses a series whose COUNT it cannot bound, instead of guessing', async () => {
    const calendar = setup(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'], occurrence('2026-12-01'));
    (calendar as { instances: WritableCalendarClient['instances'] }).instances = () =>
      Promise.resolve({ events: [], more: false });
    const tool = createCalendarUpdateTool({ calendar });
    const refused = await propose(tool, followingArgs('2026-12-01'));
    expect(refused).toMatchObject({ ok: false });
    expect(refused.error ?? '').toContain('last occurrence');
  });

  it('stops when the caller gives up: the action is never said done', async () => {
    const calendar = targetCalendar();
    (calendar as { patchEvent: WritableCalendarClient['patchEvent'] }).patchEvent = (
      _calendarId: string,
      _eventId: string,
      _patch: unknown,
      _guard: unknown,
      signal: AbortSignal,
    ) =>
      new Promise<never>((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            reject(new GoogleError('unavailable'));
          },
          { once: true },
        );
      });
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, UPDATE_ARGS));
    const controller = new AbortController();
    const run = tool.execute(
      args as never,
      toolContext({ actionId: ACTION_ID, signal: controller.signal }),
    );
    controller.abort(new Error('Le client est parti.'));
    // The run never ends done: it rejects, and the action the route carries out stays
    // interrupted, never said done.
    const outcome = await run.then(
      () => 'done' as const,
      () => 'interrupted' as const,
    );
    expect(outcome).toBe('interrupted');
  });

  it('accepts a change « following » on the last occurrence of a series the COUNT bounded', async () => {
    // Three Tuesdays: the action acts on the last one (November 10). The new series holds it
    // alone, and the ensemble of the two series keeps the three occurrences.
    const calendar = setup(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=3'], occurrence('2026-11-10'));
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-11-10')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { cut, made } = writesOf(calendar);
    expect(cut).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261110T125959Z'],
    });
    expect(made).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261110T225959Z'],
    });
  });

  it('cuts the series alone on a deletion « following », without reading the occurrences', async () => {
    // Four Tuesdays: the deletion « following » acts on the second one (November 3). The last
    // one was moved to 18 h: a deletion has no new series to bring it back into, the card says
    // nothing of it, and no occurrence is read to bound anything.
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=4'],
      occurrence('2026-11-03'),
      occurrence('2026-11-10', {
        start: { dateTime: '2026-11-10T18:00:00+01:00' },
        end: { dateTime: '2026-11-10T19:00:00+01:00' },
      }),
    );
    const tool = createCalendarDeleteTool({ calendar });
    const { args, proposal } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-atelier_20261103T130000Z',
        scope: 'following',
      }),
    );
    expect((proposal as { detail: string }).detail).not.toContain('reprendront');
    expect(calendar.writes.some(({ method }) => method === 'instances')).toBe(false);
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    // The series alone is cut; no new series is created.
    expect(calendar.writes.some(({ method }) => method === 'insert')).toBe(false);
    expect(calendar.writes.find(({ method }) => method === 'patch')).toMatchObject({
      eventId: 'serie-atelier',
      body: { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261103T125959Z'] },
    });
  });

  it('refuses a COUNT series the read cannot hold whole, its pages gone through', async () => {
    // 732 days: one more than the 730 the read follows. The read follows its pages without a
    // window, and refuses, rather than a series cut short of its end.
    const calendar = setup(['RRULE:FREQ=DAILY;COUNT=732'], occurrence('2026-10-27'));
    const tool = createCalendarUpdateTool({ calendar });
    const refused = await propose(tool, followingArgs('2026-10-27'));
    expect(refused).toMatchObject({ ok: false });
    expect(refused.error ?? '').toContain('730');
    const reads = calendar.writes.filter(({ method }) => method === 'instances');
    // A COUNT is read whole: no window of two years cuts it.
    expect(reads[0]?.window).not.toHaveProperty('timeMax');
  });

  it('bounds a COUNT series the window of two years cannot hold, its last occurrence read past it', async () => {
    // Two hundred Tuesdays from October 27, 2026: the last one stands on August 20, 2030, far
    // beyond two years. The whole series is read, and the new one ends on its day: the
    // ensemble of the two series holds the two hundred occurrences.
    const calendar = setup(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=200'], occurrence('2026-11-03'));
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-11-03')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      // August: the clocks of summer hold, the day ends at 21 h 59 UTC in Paris.
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20300820T215959Z'],
    });
    const old = await calendar.instances('perso@exemple.test', 'serie-atelier', {});
    const made_ = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(old.events.length + made_.events.length).toBe(200);
  });

  it('excludes at the hour of the new series the day an EXDATE of the rule kept away', async () => {
    // An EXDATE the rule carried at 14 h (an imported file): the last Tuesday (December 1) was
    // kept away. The occurrence of November 24 moves to 16 h, « following »: the day of the
    // exclusion stays away from the new series, at the hour it gives now, and the old series
    // keeps its EXDATE as it was.
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6', 'EXDATE;TZID=Europe/Paris:20261201T140000'],
      occurrence('2026-11-24'),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(await propose(tool, followingArgs('2026-11-24')));
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { cut, made } = writesOf(calendar);
    expect(cut).toMatchObject({
      recurrence: [
        'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261124T125959Z',
        'EXDATE;TZID=Europe/Paris:20261201T140000',
      ],
    });
    expect(made).toMatchObject({
      // The last occurrence the read still lists is the one of November 24: the day of December
      // 1 is an EXDATE, it holds no occurrence to bound, and its exclusion comes along.
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261124T225959Z', 'EXDATE:20261201T150000Z'],
    });
    const kept = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(kept.events.map(({ start }) => start.dateTime)).toEqual(['2026-11-24T15:00:00.000Z']);
  });

  it('creates the new series in the zone of the series, its exclusions at the hour it gives them', async () => {
    // The series lives in New York, the card is written in Paris: the new series stands at the
    // hour of the series in New York, and the occurrence of January 26, cancelled, stays away
    // from it, excluded at the hour the series gives.
    const calendar = targetCalendar().put(
      master(['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'], {
        start: { dateTime: '2027-01-05T09:00:00', timeZone: 'America/New_York' },
        end: { dateTime: '2027-01-05T10:00:00', timeZone: 'America/New_York' },
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20270112T140000Z',
        summary: 'Atelier',
        start: { dateTime: '2027-01-12T09:00:00-05:00' },
        end: { dateTime: '2027-01-12T10:00:00-05:00' },
        recurringEventId: 'serie-atelier',
        originalStartTime: { dateTime: '2027-01-12T09:00:00-05:00' },
      }),
    );
    calendar.put(
      event({
        id: 'serie-atelier_20270126T140000Z',
        summary: 'Atelier',
        status: 'cancelled',
        recurringEventId: 'serie-atelier',
        originalStartTime: { dateTime: '2027-01-26T09:00:00-05:00' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-atelier_20270112T140000Z',
        scope: 'following',
        title: 'Atelier renommé',
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      start: { dateTime: '2027-01-12T09:00:00', timeZone: 'America/New_York' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270210T045959Z', 'EXDATE:20270126T140000Z'],
    });
    const kept = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    // Nine o'clock in New York stands at 14 h UTC in winter: January 26 is not among them.
    expect(kept.events.map(({ start }) => start.dateTime)).toEqual([
      '2027-01-12T14:00:00.000Z',
      '2027-01-19T14:00:00.000Z',
      '2027-02-02T14:00:00.000Z',
      '2027-02-09T14:00:00.000Z',
    ]);
  });

  it('shifts the exclusions when the move carries the series to another day', async () => {
    // The series of every day at 14 h: the occurrence of November 3 is carried to the 4th,
    // « following ». The occurrence of the 5th was deleted before: excluded, it follows the
    // day too, and the last occurrence the COUNT bounded still stands, on its day carried.
    const calendar = setup(
      ['RRULE:FREQ=DAILY;COUNT=10'],
      occurrence('2026-11-03'),
      occurrence('2026-11-05', { status: 'cancelled' }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-atelier_20261103T130000Z',
        scope: 'following',
        start: '2026-11-04T16:00',
        end: '2026-11-04T17:00',
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261106T225959Z', 'EXDATE:20261106T150000Z'],
    });
    const old = await calendar.instances('perso@exemple.test', 'serie-atelier', {});
    const kept = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    // Seven the old series keeps, two the new one brings: the ten of the rule, the deleted
    // one apart.
    expect(old.events.length + kept.events.length).toBe(9);
    expect(kept.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-11-04T15:00:00.000Z',
      '2026-11-05T15:00:00.000Z',
    ]);
  });

  /** A series of 2027, its master and the occurrences the tests put in the stub. */
  function series2027(
    id: string,
    start: string,
    end: string,
    recurrence: string[],
    extra: Partial<CalendarEvent> = {},
  ): StubCalendar {
    const calendar = targetCalendar().put(
      event({
        id,
        etag: '"7"',
        summary: 'Cours',
        start: { dateTime: start },
        end: { dateTime: end },
        recurrence,
        ...extra,
      }),
    );
    return calendar;
  }

  /** An occurrence of a series of 2027, at the hour the rule gave it; the identifier is the one Google gives, from the instant in UTC. */
  function occurrence2027(
    id: string,
    utc: string,
    start: string,
    end: string,
    overrides: Partial<CalendarEvent> = {},
  ): CalendarEvent {
    return event({
      id: `${id}_${utc}`,
      summary: 'Cours',
      start: { dateTime: start },
      end: { dateTime: end },
      recurringEventId: id,
      originalStartTime: { dateTime: start },
      ...overrides,
    });
  }

  it('carries the day of the week of a weekly series the move counts, and the card says it', async () => {
    // The Tuesdays of 14 h, from January 5 on: the occurrence of January 26 was deleted, and the
    // one of January 12 is carried to the Wednesday, « following ». The new series repeats on
    // the Wednesday, the deleted one stays away on its day carried, and the last stands.
    const calendar = series2027(
      'serie-cours',
      '2027-01-05T14:00:00+01:00',
      '2027-01-05T15:00:00+01:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'],
    );
    calendar.put(
      occurrence2027(
        'serie-cours',
        '20270126T130000Z',
        '2027-01-26T14:00:00+01:00',
        '2027-01-26T15:00:00+01:00',
        { status: 'cancelled' },
      ),
    );
    calendar.put(
      occurrence2027(
        'serie-cours',
        '20270112T130000Z',
        '2027-01-12T14:00:00+01:00',
        '2027-01-12T15:00:00+01:00',
      ),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-cours_20270112T130000Z',
        scope: 'following',
        start: '2027-01-13T14:00',
        end: '2027-01-13T15:00',
      }),
    );
    const detail = (proposal as { detail: string }).detail;
    expect(detail).toContain("l'horaire passe du mardi 14 h–15 h au mercredi 14 h–15 h");
    expect(detail).toContain('Se répète : Chaque semaine, le mercredi.');
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-cours_20270112T130000Z',
        scope: 'following',
        start: '2027-01-13T14:00',
        end: '2027-01-13T15:00',
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { cut, made } = writesOf(calendar);
    expect(cut).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270112T125959Z'],
    });
    expect(made).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270210T225959Z', 'EXDATE:20270127T130000Z'],
    });
    const old = await calendar.instances('perso@exemple.test', 'serie-cours', {});
    const made_ = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    // One the old series keeps, four the new one brings: the six of the rule, the deleted one
    // apart.
    expect(old.events.map(({ start }) => start.dateTime)).toEqual(['2027-01-05T13:00:00.000Z']);
    expect(made_.events.map(({ start }) => start.dateTime)).toEqual([
      '2027-01-13T13:00:00.000Z',
      '2027-01-20T13:00:00.000Z',
      '2027-02-03T13:00:00.000Z',
      '2027-02-10T13:00:00.000Z',
    ]);
  });

  it('carries a weekly series past midnight to the day its new hour stands on', async () => {
    // The Tuesdays of 23 h 30: the occurrence of January 12 is carried to Wednesday 00 h 30,
    // « following ». The rule repeats on the Wednesday, and the deleted Tuesday of January 26
    // stays away from the Wednesday of January 27.
    const calendar = series2027(
      'serie-tard',
      '2027-01-05T23:30:00+01:00',
      '2027-01-06T00:00:00+01:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'],
    );
    calendar.put(
      occurrence2027(
        'serie-tard',
        '20270126T223000Z',
        '2027-01-26T23:30:00+01:00',
        '2027-01-27T00:00:00+01:00',
        { status: 'cancelled' },
      ),
    );
    calendar.put(
      occurrence2027(
        'serie-tard',
        '20270112T223000Z',
        '2027-01-12T23:30:00+01:00',
        '2027-01-13T00:00:00+01:00',
      ),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-tard_20270112T223000Z',
        scope: 'following',
        start: '2027-01-13T00:30',
        end: '2027-01-13T01:00',
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270210T225959Z', 'EXDATE:20270126T233000Z'],
    });
    const made_ = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(made_.events.map(({ start }) => start.dateTime)).toEqual([
      '2027-01-12T23:30:00.000Z',
      '2027-01-19T23:30:00.000Z',
      '2027-02-02T23:30:00.000Z',
      '2027-02-09T23:30:00.000Z',
    ]);
  });

  it('carries the day of an all-day weekly series, its exclusions and its bound with it', async () => {
    // The Tuesdays, whole days, from January 5 on: the day of January 26 was kept away by an
    // EXDATE of the rule, and the one of January 12 is carried to Wednesday, « following ».
    const calendar = targetCalendar().put(
      event({
        id: 'serie-jour',
        etag: '"7"',
        summary: 'Cours',
        start: { date: '2027-01-05' },
        end: { date: '2027-01-06' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6', 'EXDATE;VALUE=DATE:20270126'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-jour_20270112',
        summary: 'Cours',
        start: { date: '2027-01-12' },
        end: { date: '2027-01-13' },
        recurringEventId: 'serie-jour',
        originalStartTime: { date: '2027-01-12' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal, args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-jour_20270112',
        scope: 'following',
        start: '2027-01-13',
        end: '2027-01-13',
      }),
    );
    const detail = (proposal as { detail: string }).detail;
    expect(detail).toContain("l'horaire passe du mardi 12 janvier au mercredi 13 janvier");
    expect(detail).toContain('Se répète : Chaque semaine, le mercredi.');
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270210', 'EXDATE;VALUE=DATE:20270127'],
    });
    const old = await calendar.instances('perso@exemple.test', 'serie-jour', {});
    const made_ = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(old.events.map(({ start }) => start.date)).toEqual(['2027-01-05']);
    expect(made_.events.map(({ start }) => start.date)).toEqual([
      '2027-01-13',
      '2027-01-20',
      '2027-02-03',
      '2027-02-10',
    ]);
  });

  it('carries an all-day series of a far-east zone by its dates alone', async () => {
    // The whole days of an everyday series, in Auckland (UTC+13 in January): the occurrence of
    // January 6 is carried to the 7th. The days follow the dates, not the instants read at
    // noon in UTC, which a zone east of UTC would carry to the day after.
    const auckland: CalendarInfo[] = [
      {
        id: 'perso@exemple.test',
        name: 'Perso',
        primary: true,
        accessRole: 'owner',
        timeZone: 'Pacific/Auckland',
        color: '#039BE5',
      },
    ];
    const calendar = new StubCalendar(auckland, 'Pacific/Auckland').put(
      event({
        id: 'serie-jour',
        etag: '"7"',
        summary: 'Cours',
        start: { date: '2027-01-04' },
        end: { date: '2027-01-05' },
        recurrence: ['RRULE:FREQ=DAILY;COUNT=8', 'EXDATE;VALUE=DATE:20270108'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-jour_20270106',
        summary: 'Cours',
        start: { date: '2027-01-06' },
        end: { date: '2027-01-07' },
        recurringEventId: 'serie-jour',
        originalStartTime: { date: '2027-01-06' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-jour_20270106',
        scope: 'following',
        start: '2027-01-07',
        end: '2027-01-07',
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      start: { date: '2027-01-07' },
      recurrence: ['RRULE:FREQ=DAILY;UNTIL=20270112', 'EXDATE;VALUE=DATE:20270109'],
    });
    const made_ = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(made_.events.map(({ start }) => start.date)).toEqual([
      '2027-01-07',
      '2027-01-08',
      '2027-01-10',
      '2027-01-11',
      '2027-01-12',
    ]);
  });

  it('refuses to carry a series it cannot move to another day, and says what remains possible', async () => {
    // Two days a week: carried a day later, the rule would not hold any more.
    const calendar = targetCalendar().put(
      event({
        id: 'serie-deux',
        etag: '"7"',
        summary: 'Cours',
        start: { dateTime: '2026-11-30T14:00:00+01:00' },
        end: { dateTime: '2026-11-30T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6'],
      }),
    );
    calendar.put(
      occurrence2027(
        'serie-deux',
        '20261202T130000Z',
        '2026-12-02T14:00:00+01:00',
        '2026-12-02T15:00:00+01:00',
      ),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const refused = await propose(tool, {
      calendar: PERSO,
      eventId: 'serie-deux_20261202T130000Z',
      scope: 'following',
      start: '2026-12-03T16:00',
      end: '2026-12-03T17:00',
    });
    expect(refused).toMatchObject({ ok: false });
    expect(refused.error ?? '').toContain('another day');
    expect(refused.owner ?? '').toContain('Je ne sais pas encore déplacer à un autre jour');
    // A monthly series on a day of the month: the same.
    const monthly = targetCalendar().put(
      event({
        id: 'serie-mensuel',
        etag: '"7"',
        summary: 'Cours',
        start: { dateTime: '2026-12-15T14:00:00+01:00' },
        end: { dateTime: '2026-12-15T15:00:00+01:00' },
        recurrence: ['RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=6'],
      }),
    );
    monthly.put(
      occurrence2027(
        'serie-mensuel',
        '20261215T130000Z',
        '2026-12-15T14:00:00+01:00',
        '2026-12-15T15:00:00+01:00',
      ),
    );
    const monthlyTool = createCalendarUpdateTool({ calendar: monthly });
    const monthlyRefused = await propose(monthlyTool, {
      calendar: PERSO,
      eventId: 'serie-mensuel_20261215T130000Z',
      scope: 'following',
      start: '2026-12-16T16:00',
      end: '2026-12-16T17:00',
    });
    expect(monthlyRefused).toMatchObject({ ok: false });
    expect(monthlyRefused.owner ?? '').toContain('déplacer à un autre jour');
  });

  it('refuses to turn a whole series into an all-day one, or the reverse', async () => {
    // An everyday series at 14 h: the occurrences carried to whole days, « following » — the
    // tool does not re-create a series in the other kind.
    const calendar = setup(['RRULE:FREQ=DAILY;COUNT=6'], occurrence('2026-12-01'));
    const tool = createCalendarUpdateTool({ calendar });
    const refused = await propose(tool, {
      calendar: PERSO,
      eventId: 'serie-atelier_20261201T130000Z',
      scope: 'following',
      start: '2026-12-01',
      end: '2026-12-01',
      allDay: true,
    });
    expect(refused).toMatchObject({ ok: false });
    expect(refused.owner ?? '').toContain('journée entière');
    // The other way, an all-day series carried to an hour: the same.
    const allDay = targetCalendar().put(
      event({
        id: 'serie-jour',
        etag: '"7"',
        summary: 'Jour',
        start: { date: '2026-12-01' },
        end: { date: '2026-12-02' },
        recurrence: ['RRULE:FREQ=DAILY;COUNT=6'],
      }),
    );
    allDay.put(
      event({
        id: 'serie-jour_20261203',
        summary: 'Jour',
        start: { date: '2026-12-03' },
        end: { date: '2026-12-04' },
        recurringEventId: 'serie-jour',
        originalStartTime: { date: '2026-12-03' },
      }),
    );
    const allDayTool = createCalendarUpdateTool({ calendar: allDay });
    const refusedBack = await propose(allDayTool, {
      calendar: PERSO,
      eventId: 'serie-jour_20261203',
      scope: 'following',
      start: '2026-12-03T09:00',
      end: '2026-12-03T10:00',
      allDay: false,
    });
    expect(refusedBack).toMatchObject({ ok: false });
    expect(refusedBack.owner ?? '').toContain('journée entière');
  });

  it('says the occurrences changed apart on when their end, place or description left the series', async () => {
    const base = ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'];
    // An occurrence whose end alone moved: changed apart all the same.
    const ended = setup(
      base,
      occurrence('2026-12-01'),
      occurrence('2026-12-15', { end: { dateTime: '2026-12-15T20:00:00+01:00' } }),
    );
    const endedTool = createCalendarUpdateTool({ calendar: ended });
    const endedProposal = okOf(await propose(endedTool, followingArgs('2026-12-01'))).proposal;
    expect((endedProposal as { detail: string }).detail).toContain('reprendront');
    // An occurrence whose place was removed: the same.
    const placed = targetCalendar().put(
      event({
        id: 'serie-atelier',
        etag: '"7"',
        summary: 'Atelier',
        location: 'Salle A',
        start: { dateTime: '2026-10-27T14:00:00+01:00' },
        end: { dateTime: '2026-10-27T15:00:00+01:00' },
        recurrence: base,
      }),
    );
    placed.put(occurrence('2026-12-01'));
    placed.put(occurrence('2026-12-15'));
    const placedTool = createCalendarUpdateTool({ calendar: placed });
    const placedProposal = okOf(await propose(placedTool, followingArgs('2026-12-01'))).proposal;
    expect((placedProposal as { detail: string }).detail).toContain('reprendront');
    // A series whose occurrences hold the place of the series, as Google repeats it: nothing
    // said.
    const located = targetCalendar().put(
      event({
        id: 'serie-atelier',
        etag: '"7"',
        summary: 'Atelier',
        location: 'Salle A',
        start: { dateTime: '2026-10-27T14:00:00+01:00' },
        end: { dateTime: '2026-10-27T15:00:00+01:00' },
        recurrence: base,
      }),
    );
    located.put(occurrence('2026-12-01'));
    const locatedTool = createCalendarUpdateTool({ calendar: located });
    const locatedProposal = okOf(await propose(locatedTool, followingArgs('2026-12-01'))).proposal;
    expect((locatedProposal as { detail: string }).detail).not.toContain('reprendront');
  });

  it('starts the new series at the slot the rule gave the occurrence, not the one it was moved to', async () => {
    // The occurrence of January 12 was moved apart to the Wednesday, and the owner renames the
    // whole following: the new series repeats on the Tuesday, at the hour of the series — the
    // move of the occurrence does not carry, and the card says no change of hour.
    const calendar = series2027(
      'serie-cours',
      '2027-01-05T14:00:00+01:00',
      '2027-01-05T15:00:00+01:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'],
    );
    calendar.put(
      event({
        id: 'serie-cours_20270112T130000Z',
        summary: 'Cours',
        start: { dateTime: '2027-01-13T14:00:00+01:00' },
        end: { dateTime: '2027-01-13T15:00:00+01:00' },
        recurringEventId: 'serie-cours',
        originalStartTime: { dateTime: '2027-01-12T14:00:00+01:00' },
      }),
    );
    calendar.put(
      occurrence2027(
        'serie-cours',
        '20270126T130000Z',
        '2027-01-26T14:00:00+01:00',
        '2027-01-26T15:00:00+01:00',
        {
          status: 'cancelled',
        },
      ),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal, args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-cours_20270112T130000Z',
        scope: 'following',
        title: 'Cours renommé',
      }),
    );
    const detail = (proposal as { detail: string }).detail;
    expect(detail).toContain('le titre devient « Cours renommé »');
    expect(detail).not.toContain('horaire passe');
    expect(detail).toContain('Événement : le mardi 12 janvier, de 14 h à 15 h');
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { cut, made } = writesOf(calendar);
    expect(cut).toMatchObject({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270112T125959Z'],
    });
    expect(made).toMatchObject({
      start: { dateTime: '2027-01-12T14:00:00', timeZone: 'Europe/Paris' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270209T225959Z', 'EXDATE:20270126T130000Z'],
    });
    const old = await calendar.instances('perso@exemple.test', 'serie-cours', {});
    const made_ = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(old.events.map(({ start }) => start.dateTime)).toEqual(['2027-01-05T13:00:00.000Z']);
    expect(made_.events.map(({ start }) => start.dateTime)).toEqual([
      '2027-01-12T13:00:00.000Z',
      '2027-01-19T13:00:00.000Z',
      '2027-02-02T13:00:00.000Z',
      '2027-02-09T13:00:00.000Z',
    ]);
  });

  it('starts the new series at the hour of the series when the occurrence was moved within its day', async () => {
    // The occurrence of January 12 was moved from 14 h to 16 h: renamed « following », the
    // series to come stands at 14 h, and the deleted Tuesday is excluded at 14 h, not at 16 h.
    const calendar = series2027(
      'serie-cours',
      '2027-01-05T14:00:00+01:00',
      '2027-01-05T15:00:00+01:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'],
    );
    calendar.put(
      event({
        id: 'serie-cours_20270112T130000Z',
        summary: 'Cours',
        start: { dateTime: '2027-01-12T16:00:00+01:00' },
        end: { dateTime: '2027-01-12T17:00:00+01:00' },
        recurringEventId: 'serie-cours',
        originalStartTime: { dateTime: '2027-01-12T14:00:00+01:00' },
      }),
    );
    calendar.put(
      occurrence2027(
        'serie-cours',
        '20270126T130000Z',
        '2027-01-26T14:00:00+01:00',
        '2027-01-26T15:00:00+01:00',
        {
          status: 'cancelled',
        },
      ),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-cours_20270112T130000Z',
        scope: 'following',
        title: 'Cours renommé',
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      start: { dateTime: '2027-01-12T14:00:00', timeZone: 'Europe/Paris' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270209T225959Z', 'EXDATE:20270126T130000Z'],
    });
  });

  it('renames a monthly series it cannot move, its rule and exclusions on the day of the rule', async () => {
    // A rent due on the 15th of every month: the occurrence of February 15 was moved apart to
    // the 16th, and the owner renames the whole following. The rule stays on the 15th, the
    // deleted April 15 is excluded on the 15th, and nothing is refused.
    const calendar = series2027(
      'serie-loyer',
      '2027-01-15T14:00:00+01:00',
      '2027-01-15T15:00:00+01:00',
      ['RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=6'],
    );
    calendar.put(
      event({
        id: 'serie-loyer_20270215T130000Z',
        summary: 'Loyer',
        start: { dateTime: '2027-02-16T14:00:00+01:00' },
        end: { dateTime: '2027-02-16T15:00:00+01:00' },
        recurringEventId: 'serie-loyer',
        originalStartTime: { dateTime: '2027-02-15T14:00:00+01:00' },
      }),
    );
    calendar.put(
      occurrence2027(
        'serie-loyer',
        '20270415T120000Z',
        '2027-04-15T14:00:00+02:00',
        '2027-04-15T15:00:00+02:00',
        {
          status: 'cancelled',
        },
      ),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-loyer_20270215T130000Z',
        scope: 'following',
        title: 'Loyer renommé',
      }),
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      start: { dateTime: '2027-02-15T14:00:00', timeZone: 'Europe/Paris' },
      recurrence: [
        'RRULE:FREQ=MONTHLY;BYMONTHDAY=15;UNTIL=20270615T215959Z',
        'EXDATE:20270415T120000Z',
      ],
    });
    const old = await calendar.instances('perso@exemple.test', 'serie-loyer', {});
    const made_ = await calendar.instances(
      'perso@exemple.test',
      '0123456789ab4cde8f0123456789abcd',
      {},
    );
    expect(old.events.map(({ start }) => start.dateTime)).toEqual(['2027-01-15T13:00:00.000Z']);
    expect(made_.events.map(({ start }) => start.dateTime)).toEqual([
      '2027-02-15T13:00:00.000Z',
      '2027-03-15T13:00:00.000Z',
      '2027-05-15T12:00:00.000Z',
      '2027-06-15T12:00:00.000Z',
    ]);
  });

  it('counts the days of a move from the slot the rule gave, when the occurrence was moved apart', async () => {
    // The occurrence of January 12 was moved to the Wednesday; the owner carries the whole
    // following to the Thursday: two days from the Tuesday the rule gave, not one from the
    // Wednesday the occurrence stands on.
    const calendar = series2027(
      'serie-cours',
      '2027-01-05T14:00:00+01:00',
      '2027-01-05T15:00:00+01:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'],
    );
    calendar.put(
      event({
        id: 'serie-cours_20270112T130000Z',
        summary: 'Cours',
        start: { dateTime: '2027-01-13T14:00:00+01:00' },
        end: { dateTime: '2027-01-13T15:00:00+01:00' },
        recurringEventId: 'serie-cours',
        originalStartTime: { dateTime: '2027-01-12T14:00:00+01:00' },
      }),
    );
    calendar.put(
      occurrence2027(
        'serie-cours',
        '20270126T130000Z',
        '2027-01-26T14:00:00+01:00',
        '2027-01-26T15:00:00+01:00',
        {
          status: 'cancelled',
        },
      ),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal, args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-cours_20270112T130000Z',
        scope: 'following',
        start: '2027-01-14T14:00',
        end: '2027-01-14T15:00',
      }),
    );
    expect((proposal as { detail: string }).detail).toContain(
      "l'horaire passe du mardi 14 h–15 h au jeudi 14 h–15 h",
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      start: { dateTime: '2027-01-14T14:00:00', timeZone: 'Europe/Paris' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20270211T225959Z', 'EXDATE:20270128T130000Z'],
    });
  });

  it('says nothing of the occurrences changed apart when the series crosses the change of clock', async () => {
    // The series starts on the very day the clocks change, from 00 h 30 to 03 h 30: its length
    // read in instants is one hour short of the ones that follow. The occurrences that follow
    // are not changed apart for that, and the card says nothing of it.
    const calendar = series2027(
      'serie-nuit',
      '2027-03-28T00:30:00+01:00',
      '2027-03-28T03:30:00+02:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=SU;COUNT=4'],
    );
    calendar.put(
      occurrence2027(
        'serie-nuit',
        '20270403T223000Z',
        '2027-04-04T00:30:00+02:00',
        '2027-04-04T03:30:00+02:00',
      ),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-nuit_20270403T223000Z',
        scope: 'following',
        title: 'Nuit renommée',
      }),
    );
    expect((proposal as { detail: string }).detail).not.toContain('reprendront');
  });

  it('judges the day a move counts in the zone of the series, the card says it', async () => {
    // The series stands in New York at 20 h, which the card reads 02 h the day after in Paris.
    // The occurrence of January 12 is carried to 00 h 30 the day after, New York time: the day
    // moves in New York, not in Paris, and the card says the day of the series.
    const calendar = targetCalendar().put(
      event({
        id: 'serie-ny',
        etag: '"7"',
        summary: 'Cours',
        start: { dateTime: '2027-01-05T20:00:00', timeZone: 'America/New_York' },
        end: { dateTime: '2027-01-05T21:00:00', timeZone: 'America/New_York' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=6'],
      }),
    );
    calendar.put(
      event({
        id: 'serie-ny_20270113T010000Z',
        summary: 'Cours',
        start: { dateTime: '2027-01-12T20:00:00-05:00' },
        end: { dateTime: '2027-01-12T21:00:00-05:00' },
        recurringEventId: 'serie-ny',
        originalStartTime: { dateTime: '2027-01-12T20:00:00-05:00' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal, args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-ny_20270113T010000Z',
        scope: 'following',
        start: '2027-01-13T06:30',
        end: '2027-01-13T07:30',
      }),
    );
    expect((proposal as { detail: string }).detail).toContain(
      "l'horaire passe du mardi 20 h–21 h au mercredi 00 h 30–01 h 30, à l'heure de la série (America/New_York)",
    );
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const { made } = writesOf(calendar);
    expect(made).toMatchObject({
      start: { dateTime: '2027-01-13T00:30:00', timeZone: 'America/New_York' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20270211T045959Z'],
    });
  });

  it('starts the new series with the length of the series, not the one the occurrence was changed to', async () => {
    // The occurrence of January 12 was stretched apart to 14 h–17 h: renamed « following »,
    // the series to come lasts the hour the series gives, and the card says no change of hour.
    const calendar = series2027(
      'serie-cours',
      '2027-01-05T14:00:00+01:00',
      '2027-01-05T15:00:00+01:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=4'],
    );
    calendar.put(
      event({
        id: 'serie-cours_20270112T130000Z',
        summary: 'Cours',
        start: { dateTime: '2027-01-12T14:00:00+01:00' },
        end: { dateTime: '2027-01-12T17:00:00+01:00' },
        recurringEventId: 'serie-cours',
        originalStartTime: { dateTime: '2027-01-12T14:00:00+01:00' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal, args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-cours_20270112T130000Z',
        scope: 'following',
        title: 'Cours renommé',
      }),
    );
    expect((cardOf(proposal) as { event: { end?: string } }).event.end).toBe('2027-01-12T15:00');
    expect((proposal as { detail: string }).detail).not.toContain('horaire passe');
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: {
        start: { dateTime: '2027-01-12T14:00:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2027-01-12T15:00:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270126T225959Z'],
      },
    });
  });

  it('starts the new series at the slot of the series when the occurrence was moved and stretched', async () => {
    // The occurrence of January 12 was moved to the Wednesday and stretched to 14 h–17 h:
    // renamed « following », the series to come stands on the Tuesday, 14 h–15 h.
    const calendar = series2027(
      'serie-cours',
      '2027-01-05T14:00:00+01:00',
      '2027-01-05T15:00:00+01:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=4'],
    );
    calendar.put(
      event({
        id: 'serie-cours_20270112T130000Z',
        summary: 'Cours',
        start: { dateTime: '2027-01-13T14:00:00+01:00' },
        end: { dateTime: '2027-01-13T17:00:00+01:00' },
        recurringEventId: 'serie-cours',
        originalStartTime: { dateTime: '2027-01-12T14:00:00+01:00' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal, args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-cours_20270112T130000Z',
        scope: 'following',
        title: 'Cours renommé',
      }),
    );
    const detail = (proposal as { detail: string }).detail;
    expect(detail).not.toContain('horaire passe');
    expect(detail).toContain('Événement : le mardi 12 janvier, de 14 h à 15 h');
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    expect(calendar.writes.find(({ method }) => method === 'insert')).toMatchObject({
      body: {
        start: { dateTime: '2027-01-12T14:00:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2027-01-12T15:00:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270126T225959Z'],
      },
    });
  });

  it('keeps the title and the place of the series when the occurrence was changed apart', async () => {
    // The occurrence of January 12 was renamed apart « Cours (salle B) » and given a place of
    // its own: the following is carried to 16 h, and the series to come keeps the title and
    // the place of the series — the card says the hour alone.
    const calendar = series2027(
      'serie-cours',
      '2027-01-05T14:00:00+01:00',
      '2027-01-05T15:00:00+01:00',
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=4'],
    );
    calendar.put(
      event({
        id: 'serie-cours_20270112T130000Z',
        summary: 'Cours (salle B)',
        location: 'Salle B',
        start: { dateTime: '2027-01-12T14:00:00+01:00' },
        end: { dateTime: '2027-01-12T15:00:00+01:00' },
        recurringEventId: 'serie-cours',
        originalStartTime: { dateTime: '2027-01-12T14:00:00+01:00' },
      }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal, args } = okOf(
      await propose(tool, {
        calendar: PERSO,
        eventId: 'serie-cours_20270112T130000Z',
        scope: 'following',
        start: '2027-01-12T16:00',
        end: '2027-01-12T17:00',
      }),
    );
    const detail = (proposal as { detail: string }).detail;
    expect(detail).toContain("l'horaire passe de 14 h–15 h à 16 h–17 h");
    expect(detail).not.toContain('salle B');
    expect(detail).not.toContain('Salle B');
    await tool.execute(args as never, toolContext({ actionId: ACTION_ID }));
    const made = calendar.writes.find(({ method }) => method === 'insert')?.body as {
      summary?: string;
      location?: string;
    };
    expect(made).toMatchObject({
      summary: 'Cours',
      start: { dateTime: '2027-01-12T16:00:00', timeZone: 'Europe/Paris' },
    });
    expect(made.location).toBeUndefined();
  });

  it('says the occurrences changed apart on when their length is a whole day more', async () => {
    // The occurrence of December 15 was stretched to a whole day more, its hours kept: changed
    // apart all the same, and the card says it.
    const calendar = setup(
      ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'],
      occurrence('2026-12-01'),
      occurrence('2026-12-15', { end: { dateTime: '2026-12-16T15:00:00+01:00' } }),
    );
    const tool = createCalendarUpdateTool({ calendar });
    const { proposal } = okOf(await propose(tool, followingArgs('2026-12-01')));
    expect((proposal as { detail: string }).detail).toContain('reprendront');
  });

  it('lets an error that is not Google’s speak for itself, instead of calling Google down', async () => {
    const calendar = targetCalendar();
    (calendar as { getEvent: WritableCalendarClient['getEvent'] }).getEvent = () =>
      Promise.reject(new Error('The stub broke.'));
    const tool = createCalendarUpdateTool({ calendar });
    await expect(propose(tool, UPDATE_ARGS)).rejects.toThrow('The stub broke.');
  });
});

describe('the tools of the calendar, where to connect Google again (#570)', () => {
  const IN_APP = 'Réglages › Google';

  /** What the server arguments of a change throw when Google cannot be read. */
  async function refusalOf(tool: ToolDefinition): Promise<unknown> {
    try {
      await tool.serverArgs?.collect(toolContext(), UPDATE_ARGS);
    } catch (error) {
      return error;
    }
    throw new Error('The card was built.');
  }

  /** What a disconnected run answers the model: the fixed text of the failure. */
  async function runError(tool: ToolDefinition, args: unknown): Promise<string> {
    const result = await tool.execute(args, toolContext({ actionId: ACTION_ID }));
    expect(result).toMatchObject({ ok: false, failure: 'disconnected' });
    return (result as { error: string }).error;
  }

  it('sends the owner to Réglages › Google when a card cannot be built', async () => {
    const down = new StubCalendar();
    down.scripted.push('throw-disconnected');
    const tool = createCalendarUpdateTool({ calendar: down, appConnect: true });
    const caught = await refusalOf(tool);
    expect(caught).toBeInstanceOf(ProposalUnavailable);
    expect(caught).toMatchObject({
      forModel: expect.stringContaining(IN_APP) as unknown,
      forOwner: "L'agenda est déconnecté : reconnecte-le dans Réglages › Google.",
    });
    expect((caught as ProposalUnavailable).forModel).not.toContain('PC');
  });

  it('keeps the PC while the app cannot connect Google', async () => {
    const down = new StubCalendar();
    down.scripted.push('throw-disconnected');
    const tool = createCalendarUpdateTool({ calendar: down });
    const caught = await refusalOf(tool);
    expect(caught).toMatchObject({
      forModel: expect.stringContaining('from the PC') as unknown,
      forOwner: "L'agenda est déconnecté : reconnecte-le depuis le PC.",
    });
  });

  it('says so on the run of a creation, a change and a deletion', async () => {
    const created = dayCalendar();
    const create = createCalendarCreateTool({ calendar: created, appConnect: true });
    const { args: createArgs } = okOf(await propose(create, CREATE_ARGS));
    created.scripted.push('throw-disconnected');
    expect(await runError(create, createArgs)).toContain(IN_APP);

    const changed = targetCalendar();
    const update = createCalendarUpdateTool({ calendar: changed, appConnect: true });
    const { args: updateArgs } = okOf(await propose(update, UPDATE_ARGS));
    changed.scripted.push('throw-disconnected');
    expect(await runError(update, updateArgs)).toContain(IN_APP);

    const deleted = targetCalendar();
    const remove = createCalendarDeleteTool({ calendar: deleted, appConnect: true });
    const { args: deleteArgs } = okOf(await propose(remove, DELETE_ARGS));
    deleted.scripted.push('throw-disconnected');
    expect(await runError(remove, deleteArgs)).toContain(IN_APP);
  });
});
