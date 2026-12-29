import type { Reminder, Timer } from '@murphy/shared';

import { ApiError } from '../../src/api/errors';
import { createRemindersClient, type RemindersClient } from '../../src/api/reminders';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const REMINDER_ID = '11111111-1111-4111-8111-111111111111';
const TIMER_ID = '22222222-2222-4222-8222-222222222222';

const reminder = {
  id: REMINDER_ID,
  text: 'Appeler le garage',
  dueAt: '2026-12-07T17:30:00.000Z',
  timeZone: 'Europe/Paris',
  repeat: { kind: 'none' },
  status: 'active',
  doneAt: null,
  seriesTime: '18:30',
} satisfies Reminder;

const timer = {
  id: TIMER_ID,
  label: 'Pâtes',
  endsAt: '2026-12-07T18:12:00.000Z',
  status: 'running',
} satisfies Timer;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response): { client: RemindersClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createRemindersClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers: { setTimeout: () => 1, clearTimeout: () => undefined },
  });
  return { client, calls };
}

function bodyOf(call: Call): unknown {
  const body = call.init.body;
  return typeof body === 'string' ? JSON.parse(body) : null;
}

/** The call at `index`, failing the test when none was sent. */
function callAt(calls: Call[], index: number): Call {
  const call = calls[index];
  if (call === undefined) throw new Error('Aucun appel envoyé.');
  return call;
}

function pathOf(call: Call): string {
  return new URL(call.url).pathname;
}

describe('la lecture des rappels et des minuteurs', () => {
  it('lit GET /reminders et GET /timers, les rappels illisibles laissés de côté', async () => {
    const { client } = setup((call) =>
      pathOf(call) === '/reminders'
        ? json({ reminders: [reminder, { id: 'pas-un-rappel' }] })
        : json({ timers: [timer] }),
    );
    const reminders = await client.listReminders();
    const timers = await client.listTimers();
    expect(reminders).toEqual([reminder]);
    expect(timers).toEqual([timer]);
  });
});

describe('les rappels passés (#527)', () => {
  it('lit les plus récents sans ids, et ceux des cartes avec leurs ids', async () => {
    const { client, calls } = setup(() => json({ reminders: [] }));
    await client.listPastReminders();
    await client.listPastReminders([REMINDER_ID, TIMER_ID]);
    expect(calls.map(({ url }) => url.slice(BASE.length))).toEqual([
      '/reminders/past',
      `/reminders/past?ids=${REMINDER_ID}%2C${TIMER_ID}`,
    ]);
  });

  it('ne demande rien pour une liste d’ids vide', async () => {
    const { client, calls } = setup(() => json({ reminders: [reminder] }));
    expect(await client.listPastReminders([])).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('« Fait » et « Reporter », avec l’occurrence visée', () => {
  it('« Fait » envoie l’occurrence acquittée, pas le dueAt courant du rappel', async () => {
    const { client, calls } = setup(() => json(reminder));
    await client.doneReminder(REMINDER_ID, '2026-12-07T17:30:00.000Z');
    expect(calls).toHaveLength(1);
    expect(pathOf(callAt(calls, 0))).toBe(`/reminders/${REMINDER_ID}/done`);
    expect(bodyOf(callAt(calls, 0))).toEqual({ dueAt: '2026-12-07T17:30:00.000Z' });
  });

  it('« Dans 10 min » envoie dix minutes et l’occurrence reportée', async () => {
    const { client, calls } = setup(() => json(reminder));
    await client.snoozeReminder(REMINDER_ID, 10, '2026-12-07T17:30:00.000Z');
    expect(pathOf(callAt(calls, 0))).toBe(`/reminders/${REMINDER_ID}/snooze`);
    expect(bodyOf(callAt(calls, 0))).toEqual({ minutes: 10, dueAt: '2026-12-07T17:30:00.000Z' });
  });

  it('« Dans 1 h » envoie soixante minutes et l’occurrence reportée', async () => {
    const { client, calls } = setup(() => json(reminder));
    await client.snoozeReminder(REMINDER_ID, 60, '2026-12-07T17:30:00.000Z');
    expect(bodyOf(callAt(calls, 0))).toEqual({ minutes: 60, dueAt: '2026-12-07T17:30:00.000Z' });
  });
});

describe('les annulations', () => {
  it('annule un rappel sans corps', async () => {
    const { client, calls } = setup(() => json(reminder));
    await client.cancelReminder(REMINDER_ID);
    expect(pathOf(callAt(calls, 0))).toBe(`/reminders/${REMINDER_ID}/cancel`);
    expect(callAt(calls, 0).init.body).toBeUndefined();
  });

  it('lance un minuteur par POST /timers, avec son libellé et sa durée (#588)', async () => {
    const { client, calls } = setup(() => json(timer, 201));
    const created = await client.createTimer({ label: 'Pâtes', durationMs: 300_000 });
    expect(created).toEqual(timer);
    expect(callAt(calls, 0).init.method).toBe('POST');
    expect(pathOf(callAt(calls, 0))).toBe('/timers');
    expect(bodyOf(callAt(calls, 0))).toEqual({ label: 'Pâtes', durationMs: 300_000 });
  });

  it('refuse un minuteur lancé qui revient en 200 au lieu de 201', async () => {
    const { client } = setup(() => json(timer));
    await expect(client.createTimer({ label: 'Pâtes', durationMs: 300_000 })).rejects.toThrow(
      ApiError,
    );
  });

  it('arrête un minuteur sans corps', async () => {
    const { client, calls } = setup(() => json(timer));
    await client.cancelTimer(TIMER_ID);
    expect(pathOf(callAt(calls, 0))).toBe(`/timers/${TIMER_ID}/cancel`);
    expect(callAt(calls, 0).init.body).toBeUndefined();
  });
});

describe('les échecs', () => {
  it('répond comme les autres clients : une enveloppe d’erreur devient un ApiError', async () => {
    const { client } = setup(() =>
      json({ error: { code: 'not_found', message: 'Rappel introuvable.' } }, 404),
    );
    await expect(client.doneReminder(REMINDER_ID, '2026-12-07T17:30:00.000Z')).rejects.toThrow(
      ApiError,
    );
  });

  it('signale un corps illisible comme invalid-response', async () => {
    const { client } = setup(() => json({ reminders: 'pas-une-liste' }));
    await expect(client.listReminders()).rejects.toThrow(ApiError);
  });
});

describe('la création et la modification d’un rappel, depuis la page Rappels (#282)', () => {
  it('crée par POST /reminders, avec le texte, l’instant, le fuseau et la répétition', async () => {
    const { client, calls } = setup(() => json(reminder, 201));
    const created = await client.createReminder({
      text: 'Appeler le garage',
      dueAt: '2026-12-07T17:30:00.000Z',
      timeZone: 'Europe/Paris',
      repeat: { kind: 'none' },
    });
    expect(created).toEqual(reminder);
    const call = callAt(calls, 0);
    expect(call.init.method).toBe('POST');
    expect(pathOf(call)).toBe('/reminders');
    expect(bodyOf(call)).toEqual({
      text: 'Appeler le garage',
      dueAt: '2026-12-07T17:30:00.000Z',
      timeZone: 'Europe/Paris',
      repeat: { kind: 'none' },
    });
  });

  it('modifie par PATCH /reminders/:id, l’identifiant encodé, avec seulement ce qui change', async () => {
    const { client, calls } = setup(() => json({ ...reminder, text: 'Garage' }));
    const changed = await client.updateReminder(REMINDER_ID, {
      text: 'Garage',
      repeat: { kind: 'daily' },
    });
    expect(changed.text).toBe('Garage');
    const call = callAt(calls, 0);
    expect(call.init.method).toBe('PATCH');
    expect(pathOf(call)).toBe(`/reminders/${REMINDER_ID}`);
    expect(bodyOf(call)).toEqual({ text: 'Garage', repeat: { kind: 'daily' } });
  });

  it('rejette une création que le serveur refuse', async () => {
    const { client } = setup(() =>
      json({ error: { code: 'invalid_request', message: 'Texte du rappel invalide.' } }, 400),
    );
    await expect(
      client.createReminder({
        text: 'x',
        dueAt: '2026-12-07T17:30:00.000Z',
        repeat: { kind: 'none' },
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});
