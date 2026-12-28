import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type {
  CalendarEvent,
  CalendarInfo,
  EventsAnswer,
  WritableCalendarClient,
} from '../google/calendar.js';
import { GoogleError } from '../google/http.js';
import { toolContext } from '../../test/toolContext.js';
import { trainingBench, type TrainingBench } from '../../test/trainingTools.js';
import { eventIdForAction } from './calendarCard.js';
import { calendarRefs } from './calendarEvents.js';
import { withSessionCreation, withSessionUnlinking } from './calendarSessions.js';
import {
  createCalendarCreateTool,
  createCalendarDeleteTool,
  createCalendarUpdateTool,
} from './calendarWrite.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import { toSdkTools, type ToolDefinition } from './registry.js';

const PERSO = 'perso@exemple.test';
const FAMILLE = 'famille@group.calendar.exemple.test';
const CALENDARS: CalendarInfo[] = [
  {
    id: PERSO,
    name: 'Perso',
    primary: true,
    accessRole: 'owner',
    timeZone: 'Europe/Paris',
    color: null,
  },
  {
    id: FAMILLE,
    name: 'Famille',
    primary: false,
    accessRole: 'writer',
    timeZone: 'Europe/Paris',
    color: null,
  },
];
const PERSO_REF = calendarRefs([PERSO, FAMILLE]).get(PERSO) ?? '';

/** A calendar of the tests: events by `calendarId/eventId`, a status scripted for the next write. */
class StubCalendar implements WritableCalendarClient {
  readonly events = new Map<string, CalendarEvent>();
  readonly inserts: string[] = [];
  /** The status the next patch or delete answers with, instead of the state. */
  next: number | undefined;

  put(id: string, calendarId = PERSO, status: CalendarEvent['status'] = 'confirmed'): void {
    this.events.set(`${calendarId}/${id}`, {
      id,
      etag: '"1"',
      status,
      summary: 'Salle · bas du corps',
      start: { dateTime: '2026-12-17T18:30:00+01:00' },
      end: { dateTime: '2026-12-17T19:30:00+01:00' },
    });
  }

  listCalendars(): Promise<CalendarInfo[]> {
    return Promise.resolve(CALENDARS);
  }

  listEvents(): Promise<EventsAnswer> {
    return Promise.resolve({ events: [], more: false });
  }

  getEvent(calendarId: string, eventId: string): Promise<CalendarEvent | undefined> {
    return Promise.resolve(this.events.get(`${calendarId}/${eventId}`));
  }

  insertEvent(
    calendarId: string,
    event: Parameters<WritableCalendarClient['insertEvent']>[1],
  ): Promise<CalendarEvent> {
    const id = event.id ?? 'nouveau';
    this.inserts.push(id);
    if (this.events.has(`${calendarId}/${id}`)) throw new GoogleError('unavailable', 409);
    this.put(id, calendarId);
    const created = this.events.get(`${calendarId}/${id}`);
    if (created === undefined) throw new Error('Not created.');
    return Promise.resolve(created);
  }

  patchEvent(calendarId: string, eventId: string): Promise<CalendarEvent> {
    const status = this.next;
    this.next = undefined;
    if (status !== undefined) throw new GoogleError('unavailable', status);
    const event = this.events.get(`${calendarId}/${eventId}`);
    if (event === undefined) throw new GoogleError('unavailable', 404);
    const changed = { ...event, etag: '"2"' };
    this.events.set(`${calendarId}/${eventId}`, changed);
    return Promise.resolve(changed);
  }

  deleteEvent(calendarId: string, eventId: string): Promise<void> {
    const status = this.next;
    this.next = undefined;
    if (status !== undefined) throw new GoogleError('unavailable', status);
    this.events.delete(`${calendarId}/${eventId}`);
    return Promise.resolve();
  }

  moveEvent(): Promise<CalendarEvent> {
    throw new Error('Not in these tests.');
  }

  instances(): Promise<{ events: CalendarEvent[]; more: boolean }> {
    return Promise.resolve({ events: [], more: false });
  }
}

/** The model's creation of the event of the gym session of Thursday 17 December. */
function creation(sessionId: string, overrides: Record<string, unknown> = {}) {
  return {
    title: 'Salle · bas du corps',
    start: '2026-12-17T18:30',
    end: '2026-12-17T19:30',
    allDay: false,
    trainingSessionId: sessionId,
    ...overrides,
  };
}

describe('the events of the sessions of the training (#337)', () => {
  let calendar: StubCalendar;

  beforeEach(() => {
    calendar = new StubCalendar();
  });

  describe('a creation tied to a session', () => {
    let bench: TrainingBench;
    let tool: ToolDefinition;
    let gymId: string;
    let runId: string;

    beforeEach(() => {
      tool = withSessionCreation(createCalendarCreateTool({ calendar }), calendar);
      bench = trainingBench(tool);
      ({ gymId, runId } = bench.seedProgram());
    });
    afterEach(() => {
      bench.close();
    });

    it('lets the model name the session, and only that besides the creation', async () => {
      const schema = (await asSchema(toSdkTools([tool], toolContext())[tool.name]?.inputSchema)
        .jsonSchema) as { properties: Record<string, { description?: string }> };
      expect(Object.keys(schema.properties)).toContain('trainingSessionId');
      expect(Object.keys(schema.properties)).not.toContain('google');
      expect(schema.properties['trainingSessionId']?.description).toMatch(/training_read/);
    });

    it('ties the event created to its session, once, whatever the attempts', async () => {
      const { result, action } = await bench.call(creation(gymId));
      expect(result).toEqual({ ok: true, value: `${ACTION_PROPOSED} {}` });
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      const eventId = eventIdForAction(action?.id ?? '');
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBe(eventId);
      // « Tout créer » again, or an answer lost: the event is read back, never made twice.
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(calendar.inserts).toEqual([eventId, eventId]);
      expect([...calendar.events.keys()]).toEqual([`${PERSO}/${eventId}`]);
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBe(eventId);
    });

    it('creates an event without a session as before, touching no session', async () => {
      const { action } = await bench.call(creation(gymId, { trainingSessionId: undefined }));
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBeNull();
    });

    it('refuses a session unknown, one not planned, or an event on another day', async () => {
      const unknown = await bench.call(creation('00000000-0000-4000-8000-0000000000ff'));
      expect(unknown.result).toMatchObject({ ok: false, error: /no session of that id/ });
      bench.db.training.reschedule(runId, { action: 'skip' });
      const skipped = await bench.call(
        creation(runId, { start: '2026-12-19', end: '2026-12-19', allDay: true }),
      );
      expect(skipped.result).toMatchObject({ ok: false, error: /no longer planned/ });
      const elsewhere = await bench.call(
        creation(gymId, { start: '2026-12-18T18:30', end: '2026-12-18T19:30' }),
      );
      expect(elsewhere.result).toMatchObject({ ok: false, error: /day of the session/ });
      expect(elsewhere.action).toBeUndefined();
    });

    it('refuses a second event for a session that has one, or whose event is already proposed', async () => {
      const first = await bench.call(creation(gymId));
      expect(first.result).toMatchObject({ ok: true });
      const again = await bench.call(creation(gymId, { title: 'Salle' }));
      expect(again.result).toMatchObject({ ok: false, error: /already proposes the event/ });
      await bench.confirm(first.action);
      const linked = await bench.call(creation(gymId, { title: 'Salle, encore' }));
      expect(linked.result).toMatchObject({ ok: false, error: /already has its event/ });
    });

    it('refuses the event of a session a card of another conversation already proposes', async () => {
      const first = await bench.call(creation(gymId));
      expect(first.result).toMatchObject({ ok: true });
      const other = bench.db.conversations.create().id;
      const again = await bench.call(creation(gymId, { title: 'Salle' }), other);
      expect(again.result).toMatchObject({ ok: false, error: /already proposes the event/ });
      expect(again.action).toBeUndefined();
    });

    it('creates one event alone when two cards of the session are confirmed at once', async () => {
      // A first card failed, confirmable again; a second one proposed meanwhile elsewhere.
      const first = await bench.call(creation(gymId));
      if (first.action === undefined) throw new Error('No action.');
      bench.db.actions.start(first.action.id);
      bench.db.actions.finish(first.action.id, { state: 'failed', failure: 'outage' });
      const other = bench.db.conversations.create().id;
      const second = await bench.call(creation(gymId, { title: 'Salle' }), other);
      expect(second.result).toMatchObject({ ok: true });

      const results = await Promise.all([
        bench.confirm(first.action),
        bench.confirm(second.action),
      ]);
      expect(results[0]).toMatchObject({ ok: true });
      expect(results[1]).toMatchObject({ ok: false, failure: 'changed', error: /got its event/ });
      const eventId = eventIdForAction(first.action.id);
      expect(calendar.inserts).toEqual([eventId]);
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBe(eventId);
    });

    it('proposes the event again once the one it had is no longer in any calendar', async () => {
      bench.db.training.linkCalendarEvent(gymId, 'supprime');
      calendar.put('annule', FAMILLE, 'cancelled');
      bench.db.training.linkCalendarEvent(runId, 'annule');
      const { result, action } = await bench.call(creation(gymId));
      expect(result).toMatchObject({ ok: true });
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBe(
        eventIdForAction(action?.id ?? ''),
      );
      const run = await bench.call(
        creation(runId, { start: '2026-12-19', end: '2026-12-19', allDay: true }),
      );
      expect(run.result).toMatchObject({ ok: true });
    });

    it.each([
      ['moved', { action: 'move', day: '2026-12-18' }],
      ['postponed', { action: 'postpone' }],
      ['skipped', { action: 'skip' }],
    ] as const)(
      'creates nothing for a session %s since the card, and ties nothing',
      async (_, change) => {
        const { action } = await bench.call(creation(gymId));
        bench.db.training.reschedule(gymId, change);
        expect(await bench.confirm(action)).toMatchObject({
          ok: false,
          failure: 'changed',
          error: /La séance a changé depuis la carte/,
        });
        expect(calendar.inserts).toEqual([]);
        expect(bench.db.training.getSession(gymId)?.calendarEventId).toBeNull();
      },
    );

    it('creates nothing once the program of the session is no longer active', async () => {
      const { action } = await bench.call(creation(gymId));
      bench.seedProgram();
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(calendar.inserts).toEqual([]);
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBeNull();
    });

    it('refuses an event that repeats for a session, which happens once', async () => {
      const { result, action } = await bench.call(
        creation(gymId, { repeat: { frequency: 'daily' } }),
      );
      expect(result).toMatchObject({ ok: false, error: /never repeats/ });
      expect(action).toBeUndefined();
    });

    it('creates nothing once the session got another event, or is gone', async () => {
      const { action } = await bench.call(creation(gymId));
      calendar.put('ailleurs');
      bench.db.training.linkCalendarEvent(gymId, 'ailleurs');
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(calendar.inserts).toEqual([]);
      bench.db.training.replaceWeek(
        bench.db.training.activeProgram()?.id ?? '',
        1,
        [],
        '2026-12-16',
      );
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'gone' });
      expect(calendar.inserts).toEqual([]);
    });
  });

  describe('a change or a deletion of the event of a session', () => {
    let bench: TrainingBench;
    let gymId: string;
    const EVENT = 'seance';

    function setUp(tool: ToolDefinition): void {
      bench = trainingBench(tool);
      ({ gymId } = bench.seedProgram());
      calendar.put(EVENT);
      bench.db.training.linkCalendarEvent(gymId, EVENT);
    }
    afterEach(() => {
      bench.close();
    });

    const update = () => withSessionUnlinking(createCalendarUpdateTool({ calendar }), 'update');
    const removal = () => withSessionUnlinking(createCalendarDeleteTool({ calendar }), 'delete');
    const moved = {
      calendar: PERSO_REF,
      eventId: EVENT,
      start: '2026-12-18T18:30',
      end: '2026-12-18T19:30',
    };

    it('keeps the session tied to its event once it moved', async () => {
      setUp(update());
      const { action } = await bench.call(moved);
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBe(EVENT);
    });

    it.each([404, 410])(
      'unties the session when its event was deleted by hand (%i)',
      async (status) => {
        setUp(update());
        const { action } = await bench.call(moved);
        calendar.next = status;
        expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'gone' });
        expect(bench.db.training.getSession(gymId)?.calendarEventId).toBeNull();
      },
    );

    it('keeps the session tied when the change fails for another reason', async () => {
      setUp(update());
      const { action } = await bench.call(moved);
      calendar.next = 412;
      expect(await bench.confirm(action)).toMatchObject({ ok: false });
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBe(EVENT);
    });

    it('unties the session once its event is deleted, or found gone already', async () => {
      setUp(removal());
      const { action } = await bench.call({ calendar: PERSO_REF, eventId: EVENT });
      calendar.next = 410;
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBeNull();
    });

    it('keeps the session tied when the deletion fails', async () => {
      setUp(removal());
      const { action } = await bench.call({ calendar: PERSO_REF, eventId: EVENT });
      calendar.next = 412;
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.getSession(gymId)?.calendarEventId).toBe(EVENT);
    });
  });
});

describe('the events of the sessions, where to connect Google again (#570)', () => {
  it('sends the owner to Réglages › Google when the event of a session cannot be read', async () => {
    const down = new StubCalendar();
    down.getEvent = () => Promise.reject(new GoogleError('disconnected'));
    const create = createCalendarCreateTool({ calendar: down, appConnect: true });
    const bench = trainingBench(withSessionCreation(create, down, { appConnect: true }));
    try {
      const { gymId } = bench.seedProgram();
      bench.db.training.linkCalendarEvent(gymId, 'ancien');
      const { result, action } = await bench.call(creation(gymId));
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining('Réglages › Google') as unknown,
      });
      expect(action).toBeUndefined();
    } finally {
      bench.close();
    }
  });
});
