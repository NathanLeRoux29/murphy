import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createGoogleClient, type GoogleClient } from '../../src/api/google';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const NOT_CONNECTED =
  "Gmail n'est pas connecté : refais la connexion Google depuis le PC avant d'allumer les notifications.";

const connected = {
  state: 'connected',
  connectedAt: '2026-12-20T09:30:00.000Z',
  calendar: true,
  gmail: true,
  mailAlerts: false,
  appConnect: true,
  email: 'ton.adresse@exemple.fr',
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

function setup(respond: (call: Call) => Response): { client: GoogleClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createGoogleClient({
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

describe('googleApi.status', () => {
  it('lit GET /google/status avec le code d’accès, et rend l’état', async () => {
    const { client, calls } = setup(() => json(connected));

    await expect(client.status()).resolves.toEqual(connected);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/google/status`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.redirect).toBe('error');
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('rend l’état « disconnected » sans date', async () => {
    const none = {
      state: 'disconnected',
      calendar: false,
      gmail: false,
      mailAlerts: false,
      appConnect: false,
    };
    const { client } = setup(() => json(none));

    await expect(client.status()).resolves.toEqual(none);
  });

  it('lit l’état d’un serveur plus ancien : ni connexion depuis l’appli, ni adresse', async () => {
    const older = {
      state: 'connected',
      connectedAt: connected.connectedAt,
      calendar: true,
      gmail: true,
      mailAlerts: false,
    };
    const { client } = setup(() => json(older));

    await expect(client.status()).resolves.toEqual({ ...older, appConnect: false, email: null });
  });

  it('donne invalid-response pour un état inconnu', async () => {
    const { client } = setup(() => json({ ...connected, state: 'archive' }));

    await expectFailure(client.status(), { kind: 'invalid-response' });
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(client.status(), { kind: 'offline' });
  });
});

describe('googleApi.putGmailSettings', () => {
  it('envoie PUT /gmail/settings en JSON, et rend les réglages rangés', async () => {
    const { client, calls } = setup(() => json({ alerts: true }));

    await expect(client.putGmailSettings({ alerts: true })).resolves.toEqual({ alerts: true });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/gmail/settings`);
    expect(calls[0]?.init.method).toBe('PUT');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.get('content-type')).toContain('application/json');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ alerts: true });
  });

  it('garde le message du serveur pour une 409 (Gmail non connecté)', async () => {
    const { client } = setup(() => envelope(409, 'conflict', NOT_CONNECTED));

    await expectFailure(client.putGmailSettings({ alerts: true }), {
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: NOT_CONNECTED,
    });
  });

  it('donne invalid-response pour une réponse non conforme au contrat', async () => {
    const { client } = setup(() => json({ alerts: 'oui' }));

    await expectFailure(client.putGmailSettings({ alerts: false }), {
      kind: 'invalid-response',
    });
  });
});

describe('googleApi.connect', () => {
  const started = {
    id: 'tentative-0123456789',
    address: 'https://accounts.google.com/o/oauth2/v2/auth?state=etat',
  };

  it('envoie POST /google/connect sans corps, et rend la tentative', async () => {
    const { client, calls } = setup(() => json(started));

    await expect(client.connect()).resolves.toEqual(started);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/google/connect`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('garde le message du serveur pour une 409 (serveur non préparé)', async () => {
    const { client } = setup(() => envelope(409, 'conflict', 'Pas préparé.'));

    await expectFailure(client.connect(), {
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Pas préparé.',
    });
  });

  it('donne invalid-response pour une adresse qui n’en est pas une', async () => {
    const { client } = setup(() => json({ ...started, address: 'javascript:alert(1)' }));

    await expectFailure(client.connect(), { kind: 'invalid-response' });
  });
});

describe('googleApi.attempt', () => {
  it('lit GET /google/connect/:id, l’id encodé, et rend le résultat', async () => {
    const { client, calls } = setup(() => json({ outcome: 'connected' }));

    await expect(client.attempt('a/b c')).resolves.toBe('connected');

    expect(calls[0]?.url).toBe(`${BASE}/google/connect/a%2Fb%20c`);
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('donne invalid-response pour un résultat inconnu', async () => {
    const { client } = setup(() => json({ outcome: 'peut-etre' }));

    await expectFailure(client.attempt('x'), { kind: 'invalid-response' });
  });
});

describe('googleApi.disconnect', () => {
  it('envoie DELETE /google/connection, et rend ce que Google a répondu', async () => {
    const { client, calls } = setup(() => json({ result: 'failed' }));

    await expect(client.disconnect()).resolves.toBe('failed');

    expect(calls[0]?.url).toBe(`${BASE}/google/connection`);
    expect(calls[0]?.init.method).toBe('DELETE');
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(client.disconnect(), { kind: 'offline' });
  });
});
