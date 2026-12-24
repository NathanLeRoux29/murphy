import {
  apiErrorSchema,
  reminderListResponseSchema,
  reminderSchema,
  timerListResponseSchema,
  timerSchema,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildTestApp } from '../../test/helpers.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

const INVALID_REMINDER_BODY =
  'Le rappel demande un texte d’une ligne (1 à 120 caractères), une date en UTC et une répétition valides.';
const INVALID_DONE_BODY =
  'Le « Fait » précise l’occurrence acquittée : { "dueAt": "2026-12-14T08:00:00.000Z" }.';
const INVALID_SNOOZE_BODY =
  'Le report demande dix minutes ou une heure, avec l’occurrence reportée : { "minutes": 10, "dueAt": "2026-12-14T08:00:00.000Z" }.';
const CLOSED = 'Ce rappel est fait ou annulé : il ne se change plus.';

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

describe('reminders routes', () => {
  it('rejects every route without the access code', async () => {
    const { app } = await buildTestApp();
    const routes = [
      ['GET', '/reminders'],
      ['GET', '/reminders/past'],
      ['POST', '/reminders'],
      ['PATCH', `/reminders/${UNKNOWN_ID}`],
      ['POST', `/reminders/${UNKNOWN_ID}/done`],
      ['POST', `/reminders/${UNKNOWN_ID}/snooze`],
      ['POST', `/reminders/${UNKNOWN_ID}/cancel`],
      ['GET', '/timers'],
      ['POST', '/timers'],
      ['POST', `/timers/${UNKNOWN_ID}/cancel`],
    ] as const;
    for (const [method, url] of routes) {
      const response = await app.inject({ method, url });
      expect(response.statusCode).toBe(401);
      expectError(response.json(), 'unauthorized', "Code d'accès incorrect.");
    }
  });

  describe('POST /reminders', () => {
    it('creates a reminder, answered 201, in the time zone of the server when none is given', async () => {
      const { app, authHeaders } = await buildTestApp();
      const response = await app.inject({
        method: 'POST',
        url: '/reminders',
        headers: authHeaders,
        payload: { text: 'Appeler le garage', dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(response.statusCode).toBe(201);
      const reminder = reminderSchema.parse(response.json());
      expect(reminder.text).toBe('Appeler le garage');
      expect(reminder.status).toBe('active');
      expect(reminder.repeat).toEqual({ kind: 'none' });
      expect(reminder.timeZone).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone);
    });

    it('refuses an invalid body with a French message', async () => {
      const { app, authHeaders } = await buildTestApp();
      for (const payload of [
        { text: '', dueAt: '2026-12-14T08:00:00.000Z' },
        { text: 'Rappel' },
        { text: 'Rappel', dueAt: '2026-12-14T08:00:00+01:00' },
        { text: 'Rappel', dueAt: '2026-12-14T08:00:00.000Z', repeat: { kind: 'hourly' } },
      ]) {
        const response = await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload,
        });
        expect(response.statusCode).toBe(400);
        expectError(response.json(), 'invalid_request', INVALID_REMINDER_BODY);
      }
    });
  });

  describe('GET /reminders and /reminders/past', () => {
    it('lists the active reminders, the next to ring first, and the past ones apart', async () => {
      let clock = 1_000;
      const { app, authHeaders } = await buildTestApp({
        dbOptions: { now: () => (clock += 10) },
      });
      const create = async (text: string, dueAt: string): Promise<string> =>
        reminderIdOf(
          await app.inject({
            method: 'POST',
            url: '/reminders',
            headers: authHeaders,
            payload: { text, dueAt },
          }),
        );
      await create('Premier', '2026-12-15T08:00:00.000Z');
      await create('Second', '2026-12-14T08:00:00.000Z');
      const doneId = await create('Fait', '2026-12-13T08:00:00.000Z');
      const done = await app.inject({
        method: 'POST',
        url: `/reminders/${doneId}/done`,
        headers: authHeaders,
        payload: { dueAt: '2026-12-13T08:00:00.000Z' },
      });
      expect(done.statusCode).toBe(200);

      const active = await app.inject({ method: 'GET', url: '/reminders', headers: authHeaders });
      expect(active.statusCode).toBe(200);
      const list = reminderListResponseSchema.parse(active.json());
      expect(list.reminders.map((reminder) => reminder.text)).toEqual(['Second', 'Premier']);

      const past = await app.inject({
        method: 'GET',
        url: '/reminders/past',
        headers: authHeaders,
      });
      expect(past.statusCode).toBe(200);
      const pastList = reminderListResponseSchema.parse(past.json());
      expect(pastList.reminders.map((reminder) => reminder.text)).toEqual(['Fait']);
    });
  });

  describe('GET /reminders/past?ids= (#527)', () => {
    it('gives the past reminders of the ids asked alone, and refuses ids that are no UUIDs', async () => {
      const { app, db, authHeaders } = await buildTestApp();
      const make = (text: string) => {
        const reminder = db.reminders.create({
          text,
          dueAt: Date.UTC(2026, 11, 13, 8),
          timeZone: 'Europe/Paris',
          repeat: { kind: 'none' },
        });
        db.reminders.cancel(reminder.id);
        return reminder.id;
      };
      const asked = make('Demandé');
      make('Autre');

      const past = await app.inject({
        method: 'GET',
        url: `/reminders/past?ids=${asked}`,
        headers: authHeaders,
      });
      expect(past.statusCode).toBe(200);
      expect(
        reminderListResponseSchema.parse(past.json()).reminders.map(({ text }) => text),
      ).toEqual(['Demandé']);

      const refused = await app.inject({
        method: 'GET',
        url: '/reminders/past?ids=nope',
        headers: authHeaders,
      });
      expect(refused.statusCode).toBe(400);
    });
  });

  describe('PATCH /reminders/:id', () => {
    it('changes a reminder', async () => {
      const { app, authHeaders } = await buildTestApp();
      const created = await app.inject({
        method: 'POST',
        url: '/reminders',
        headers: authHeaders,
        payload: { text: 'Avant', dueAt: '2026-12-14T08:00:00.000Z' },
      });
      const id = reminderIdOf(created);
      const response = await app.inject({
        method: 'PATCH',
        url: `/reminders/${id}`,
        headers: authHeaders,
        payload: { text: 'Après', repeat: { kind: 'daily' } },
      });
      expect(response.statusCode).toBe(200);
      const reminder = reminderSchema.parse(response.json());
      expect(reminder.text).toBe('Après');
      expect(reminder.repeat).toEqual({ kind: 'daily' });
    });

    it('refuses an invalid identifier, an unknown reminder, an empty change and a closed one', async () => {
      const { app, authHeaders } = await buildTestApp();
      const badId = await app.inject({
        method: 'PATCH',
        url: '/reminders/not-a-uuid',
        headers: authHeaders,
        payload: { text: 'Après' },
      });
      expect(badId.statusCode).toBe(400);
      const unknown = await app.inject({
        method: 'PATCH',
        url: `/reminders/${UNKNOWN_ID}`,
        headers: authHeaders,
        payload: { text: 'Après' },
      });
      expect(unknown.statusCode).toBe(404);
      expectError(unknown.json(), 'not_found', 'Rappel introuvable.');
      const empty = await app.inject({
        method: 'PATCH',
        url: `/reminders/${UNKNOWN_ID}`,
        headers: authHeaders,
        payload: {},
      });
      expect(empty.statusCode).toBe(400);
      const created = await app.inject({
        method: 'POST',
        url: '/reminders',
        headers: authHeaders,
        payload: { text: 'Rappel', dueAt: '2026-12-14T08:00:00.000Z' },
      });
      await app.inject({
        method: 'POST',
        url: `/reminders/${reminderIdOf(created)}/cancel`,
        headers: authHeaders,
      });
      const closed = await app.inject({
        method: 'PATCH',
        url: `/reminders/${reminderIdOf(created)}`,
        headers: authHeaders,
        payload: { text: 'Après' },
      });
      expect(closed.statusCode).toBe(409);
      expectError(closed.json(), 'conflict', CLOSED);
    });
  });

  describe('POST /reminders/:id/done, /snooze, /cancel', () => {
    it('marks a simple reminder done, then refuses to change it again', async () => {
      const { app, authHeaders } = await buildTestApp();
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: { text: 'Rappel', dueAt: '2026-12-14T08:00:00.000Z' },
        }),
      );
      const done = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/done`,
        headers: authHeaders,
        payload: { dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(done.statusCode).toBe(200);
      expect(reminderSchema.parse(done.json()).status).toBe('done');
      const again = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/done`,
        headers: authHeaders,
        payload: { dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(again.statusCode).toBe(409);
    });

    it('refuses a « Fait » without a body', async () => {
      const { app, authHeaders } = await buildTestApp();
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: { text: 'Rappel', dueAt: '2026-12-14T08:00:00.000Z' },
        }),
      );
      const done = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/done`,
        headers: authHeaders,
      });
      expect(done.statusCode).toBe(400);
      expectError(done.json(), 'invalid_request', INVALID_DONE_BODY);
    });

    it('tells the hour of the series, still there after a report', async () => {
      // The report moves the next ring alone: seriesTime keeps the hour of the series, the one
      // the app needs to program the occurrences to come.
      const { app, authHeaders } = await buildTestApp({
        dbOptions: { now: () => Date.parse('2026-12-14T07:00:00.000Z') },
      });
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: {
            text: 'Quotidien',
            dueAt: '2026-12-14T08:00:00.000Z',
            timeZone: 'UTC',
            repeat: { kind: 'daily' },
          },
        }),
      );
      const snoozed = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/snooze`,
        headers: authHeaders,
        payload: { minutes: 10, dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(snoozed.statusCode).toBe(200);
      const reminder = reminderSchema.parse(snoozed.json());
      expect(reminder.dueAt).toBe('2026-12-14T08:10:00.000Z');
      expect(reminder.seriesTime).toBe('08:00');
    });

    it('acknowledges the occurrence said by the body, without skipping after a catch-up', async () => {
      const clock = Date.parse('2026-12-14T08:05:00.000Z');
      const { app, authHeaders } = await buildTestApp({
        dbOptions: { now: () => clock },
      });
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: {
            text: 'Quotidien',
            dueAt: '2026-12-14T08:00:00.000Z',
            timeZone: 'UTC',
            repeat: { kind: 'daily' },
          },
        }),
      );
      // The reading at 08:05 moves the reminder on to the next morning; the « Fait » carries the
      // occurrence that rang, and the next ring does not skip a day.
      const listed = await app.inject({ method: 'GET', url: '/reminders', headers: authHeaders });
      expect(listed.statusCode).toBe(200);
      const done = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/done`,
        headers: authHeaders,
        payload: { dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(done.statusCode).toBe(200);
      expect(reminderSchema.parse(done.json()).dueAt).toBe('2026-12-15T08:00:00.000Z');
    });

    it('refuses a « Fait » body without the occurrence said', async () => {
      const { app, authHeaders } = await buildTestApp();
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: { text: 'Rappel', dueAt: '2026-12-14T08:00:00.000Z' },
        }),
      );
      const done = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/done`,
        headers: authHeaders,
        payload: {},
      });
      expect(done.statusCode).toBe(400);
      expectError(done.json(), 'invalid_request', INVALID_DONE_BODY);
    });

    it('snoozes a reminder by ten minutes from now', async () => {
      const clock = Date.parse('2026-12-14T09:00:00.000Z');
      const { app, authHeaders } = await buildTestApp({
        dbOptions: { now: () => clock },
      });
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: { text: 'Rappel', dueAt: '2026-12-14T08:00:00.000Z' },
        }),
      );
      const snoozed = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/snooze`,
        headers: authHeaders,
        payload: { minutes: 10, dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(snoozed.statusCode).toBe(200);
      expect(reminderSchema.parse(snoozed.json()).dueAt).toBe('2026-12-14T09:10:00.000Z');
    });

    it('reports the ring a read advanced, this very day', async () => {
      // The daily 08:00 rang, the reading at 08:05 moved the reminder on to the next morning,
      // and the report from the notification carries the occurrence that rang: it rings this
      // very day at 08:15, not the day after at 08:10.
      let clock = Date.parse('2026-12-14T08:00:00.000Z');
      const { app, authHeaders } = await buildTestApp({
        dbOptions: { now: () => clock },
      });
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: {
            text: 'Quotidien',
            dueAt: '2026-12-14T08:00:00.000Z',
            timeZone: 'UTC',
            repeat: { kind: 'daily' },
          },
        }),
      );
      clock = Date.parse('2026-12-14T08:05:00.000Z');
      const listed = await app.inject({ method: 'GET', url: '/reminders', headers: authHeaders });
      expect(listed.statusCode).toBe(200);
      expect(reminderListResponseSchema.parse(listed.json()).reminders[0]?.dueAt).toBe(
        '2026-12-15T08:00:00.000Z',
      );
      const snoozed = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/snooze`,
        headers: authHeaders,
        payload: { minutes: 10, dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(snoozed.statusCode).toBe(200);
      expect(reminderSchema.parse(snoozed.json()).dueAt).toBe('2026-12-14T08:15:00.000Z');
    });

    it('refuses a report without the occurrence said', async () => {
      const { app, authHeaders } = await buildTestApp();
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: { text: 'Rappel', dueAt: '2026-12-14T08:00:00.000Z' },
        }),
      );
      const done = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/snooze`,
        headers: authHeaders,
        payload: { minutes: 10 },
      });
      expect(done.statusCode).toBe(400);
      expectError(done.json(), 'invalid_request', INVALID_SNOOZE_BODY);
    });

    it('refuses a snooze of another length, and an unknown reminder', async () => {
      const { app, authHeaders } = await buildTestApp();
      const bad = await app.inject({
        method: 'POST',
        url: `/reminders/${UNKNOWN_ID}/snooze`,
        headers: authHeaders,
        payload: { minutes: 5, dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(bad.statusCode).toBe(400);
      const unknown = await app.inject({
        method: 'POST',
        url: `/reminders/${UNKNOWN_ID}/snooze`,
        headers: authHeaders,
        payload: { minutes: 10, dueAt: '2026-12-14T08:00:00.000Z' },
      });
      expect(unknown.statusCode).toBe(404);
    });

    it('cancels a reminder, which the active list leaves', async () => {
      const { app, authHeaders } = await buildTestApp();
      const id = reminderIdOf(
        await app.inject({
          method: 'POST',
          url: '/reminders',
          headers: authHeaders,
          payload: { text: 'Rappel', dueAt: '2026-12-14T08:00:00.000Z' },
        }),
      );
      const cancelled = await app.inject({
        method: 'POST',
        url: `/reminders/${id}/cancel`,
        headers: authHeaders,
      });
      expect(cancelled.statusCode).toBe(200);
      expect(reminderSchema.parse(cancelled.json()).status).toBe('cancelled');
      const active = await app.inject({ method: 'GET', url: '/reminders', headers: authHeaders });
      expect(reminderListResponseSchema.parse(active.json()).reminders).toEqual([]);
    });
  });
});

describe('timers routes', () => {
  it('launches a timer, with or without a label, answered 201', async () => {
    const { app, authHeaders } = await buildTestApp();
    const labelled = await app.inject({
      method: 'POST',
      url: '/timers',
      headers: authHeaders,
      payload: { label: 'Pâtes', durationMs: 720_000 },
    });
    expect(labelled.statusCode).toBe(201);
    expect(timerSchema.parse(labelled.json())).toMatchObject({ label: 'Pâtes', status: 'running' });
    const plain = await app.inject({
      method: 'POST',
      url: '/timers',
      headers: authHeaders,
      payload: { durationMs: 60_000 },
    });
    expect(plain.statusCode).toBe(201);
    expect(timerSchema.parse(plain.json()).label).toBeNull();
  });

  it('refuses a duration out of bounds', async () => {
    const { app, authHeaders } = await buildTestApp();
    for (const durationMs of [999, 24 * 60 * 60 * 1_000 + 1, 1.5]) {
      const response = await app.inject({
        method: 'POST',
        url: '/timers',
        headers: authHeaders,
        payload: { durationMs },
      });
      expect(response.statusCode).toBe(400);
    }
  });

  it('lists the timers, the next to end first, a past end read done', async () => {
    let clock = 1_000;
    const { app, authHeaders } = await buildTestApp({
      dbOptions: { now: () => (clock += 10) },
    });
    await app.inject({
      method: 'POST',
      url: '/timers',
      headers: authHeaders,
      payload: { label: 'Long', durationMs: 120_000 },
    });
    const short = await app.inject({
      method: 'POST',
      url: '/timers',
      headers: authHeaders,
      payload: { durationMs: 60_000 },
    });
    // The short timer is over, the long one still running.
    clock = 100_000;
    const list = await app.inject({ method: 'GET', url: '/timers', headers: authHeaders });
    expect(list.statusCode).toBe(200);
    const timers = timerListResponseSchema.parse(list.json()).timers;
    expect(timers.map((timer) => timer.label)).toEqual([null, 'Long']);
    expect(timers[0]?.status).toBe('done');
    expect(timers[1]?.status).toBe('running');
    // A timer read done refuses to be cancelled.
    const cancelled = await app.inject({
      method: 'POST',
      url: `/timers/${timerIdOf(short)}/cancel`,
      headers: authHeaders,
    });
    expect(cancelled.statusCode).toBe(409);
  });

  it('cancels a running timer, and refuses an unknown one', async () => {
    const { app, authHeaders } = await buildTestApp();
    const timer = await app.inject({
      method: 'POST',
      url: '/timers',
      headers: authHeaders,
      payload: { durationMs: 60_000 },
    });
    const cancelled = await app.inject({
      method: 'POST',
      url: `/timers/${timerIdOf(timer)}/cancel`,
      headers: authHeaders,
    });
    expect(cancelled.statusCode).toBe(200);
    expect(timerSchema.parse(cancelled.json()).status).toBe('cancelled');
    const unknown = await app.inject({
      method: 'POST',
      url: `/timers/${UNKNOWN_ID}/cancel`,
      headers: authHeaders,
    });
    expect(unknown.statusCode).toBe(404);
  });
});

/** The id of the reminder a creation answered with, which the test knows is there. */
function reminderIdOf(response: { json: () => unknown }): string {
  const parsed = reminderSchema.parse(response.json());
  return parsed.id;
}

/** The id of the timer a creation answered with, which the test knows is there. */
function timerIdOf(response: { json: () => unknown }): string {
  return timerSchema.parse(response.json()).id;
}
