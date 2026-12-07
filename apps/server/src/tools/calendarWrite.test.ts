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
import { toolContext } from '../../test/toolContext.js';
import type { ToolContext, ToolDefinition } from './registry.js';
import { CALENDAR_CREATE_TOOL_NAME, createCalendarCreateTool } from './calendarWrite.js';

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
    window?: { timeMin?: string };
  }[] = [];
  /** The behaviors of the next answers, in order: a scripted answer instead of the state. */
  readonly scripted: (Behavior | undefined)[] = [];

  constructor(calendars: CalendarInfo[] = CALENDARS) {
    this.calendars = calendars;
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
    const changed = {
      ...current,
      ...(patch.summary === undefined ? {} : { summary: patch.summary }),
      ...(patch.start === undefined ? {} : { start: patch.start }),
      ...(patch.end === undefined ? {} : { end: patch.end }),
      ...(patch.location === undefined ? {} : { location: patch.location }),
      ...(patch.description === undefined ? {} : { description: patch.description }),
      etag: '"2"',
    };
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
    const moved = this.events.get(`${calendarId}/${eventId}`);
    if (moved === undefined) throw new GoogleError('unavailable', 404);
    this.events.delete(`${calendarId}/${eventId}`);
    this.events.set(`${destination}/${eventId}`, moved);
    return Promise.resolve(moved);
  }

  instances(
    calendarId: string,
    eventId: string,
    window: { timeMin?: string },
  ): Promise<CalendarEvent[]> {
    this.writes.push({ method: 'instances', calendarId, eventId, window });
    return Promise.resolve(
      [...this.events.values()].filter((candidate) => candidate.recurringEventId === eventId),
    );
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
    const note = tool.proposedNote === undefined ? undefined : tool.proposedNote(proposal as never);
    return { ok: true, args: args as Record<string, unknown>, proposal, note };
  } catch (error) {
    if (error instanceof ProposalRefusal) return { ok: false, error: error.forModel };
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
    ['a title with hidden characters', { ...CREATE_ARGS, title: 'Garagiste‮' }],
    ['an empty title', { ...CREATE_ARGS, title: '   ' }],
    ['a place over 200 characters', { ...CREATE_ARGS, location: 'a'.repeat(201) }],
    ['a description over 2000 characters', { ...CREATE_ARGS, description: 'a'.repeat(2001) }],
    ['a start that is no stamp', { ...CREATE_ARGS, start: 'demain 14 h 30' }],
  ])('refuses %s by its schema, before anything at all', async (_name, args) => {
    const tool = createCalendarCreateTool({ calendar: new StubCalendar() });
    await expect(propose(tool, args)).rejects.toThrow();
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
