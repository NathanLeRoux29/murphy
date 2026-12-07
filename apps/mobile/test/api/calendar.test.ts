import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createCalendarClient, type CalendarClient } from '../../src/api/calendar';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';

const calendars = [
  { name: 'Perso', primary: true, readOnly: false },
  { name: 'Famille', primary: false, readOnly: false },
  { name: 'Anniversaires', primary: false, readOnly: true },
];
const connected = {
  state: 'connected',
  connectedAt: '2026-12-06T09:30:00.000Z',
  timeZone: 'Europe/Paris',
  calendars,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function envelope(status: number, code: string, text: string): Response {
  return json({ error: { code, message: text } }, status);
}

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response): { client: CalendarClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createCalendarClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers: manualTimers(),
  });
  return { client, calls };
}

async function expectFailure(promise: Promise<unknown>, failure: ApiFailure): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('la promesse aurait dû échouer');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).failure).toEqual(failure);
  expect(String(error)).not.toContain(TOKEN);
}

describe('calendarApi.status', () => {
  it('lit GET /calendar/status avec le code d’accès, et rend l’état complet', async () => {
    const { client, calls } = setup(() => json(connected));

    await expect(client.status()).resolves.toEqual(connected);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/calendar/status`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('rend l’état « disconnected » tel quel', async () => {
    const { client } = setup(() => json({ state: 'disconnected' }));

    await expect(client.status()).resolves.toEqual({ state: 'disconnected' });
  });

  it('rend l’état « expired » tel quel', async () => {
    const { client } = setup(() => json({ state: 'expired' }));

    await expect(client.status()).resolves.toEqual({ state: 'expired' });
  });

  it('rend « connected » sans détail quand Google n’a pas répondu', async () => {
    const withoutDetail = { state: 'connected', connectedAt: connected.connectedAt };
    const { client } = setup(() => json(withoutDetail));

    await expect(client.status()).resolves.toEqual(withoutDetail);
  });

  it('donne invalid-response quand un agenda de la liste ne se lit pas', async () => {
    const { client } = setup(() =>
      json({ ...connected, calendars: [calendars[0], { name: '' }, calendars[2]] }),
    );

    await expectFailure(client.status(), { kind: 'invalid-response' });
  });

  it('donne unauthorized pour une 401', async () => {
    const { client } = setup(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));

    await expectFailure(client.status(), { kind: 'unauthorized' });
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(client.status(), { kind: 'offline' });
  });

  it('donne invalid-response pour un état inconnu', async () => {
    const { client } = setup(() => json({ state: 'future' }));

    await expectFailure(client.status(), { kind: 'invalid-response' });
  });

  it('donne invalid-response pour une réponse non conforme au contrat', async () => {
    const { client } = setup(() => json({ connected: true }));

    await expectFailure(client.status(), { kind: 'invalid-response' });
  });
});
