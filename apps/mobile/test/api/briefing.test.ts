import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createBriefingClient, type BriefingClient } from '../../src/api/briefing';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const INVALID_SETTINGS =
  'Les réglages du briefing doivent indiquer s’il est activé et une heure au format HH:MM.';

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

function setup(respond: (call: Call) => Response): { client: BriefingClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createBriefingClient({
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

describe('briefingApi.getSettings', () => {
  it('lit GET /briefing/settings avec le code d’accès, et rend les réglages', async () => {
    const { client, calls } = setup(() => json({ enabled: true, time: '07:30' }));

    await expect(client.getSettings()).resolves.toEqual({ enabled: true, time: '07:30' });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/briefing/settings`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('donne invalid-response pour une heure illisible', async () => {
    const { client } = setup(() => json({ enabled: true, time: '7h30' }));

    await expectFailure(client.getSettings(), { kind: 'invalid-response' });
  });

  it('donne unauthorized pour une 401', async () => {
    const { client } = setup(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));

    await expectFailure(client.getSettings(), { kind: 'unauthorized' });
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(client.getSettings(), { kind: 'offline' });
  });
});

describe('briefingApi.putSettings', () => {
  it('envoie PUT /briefing/settings en JSON, et rend les réglages rangés', async () => {
    const { client, calls } = setup(() => json({ enabled: false, time: '06:45' }));

    await expect(client.putSettings({ enabled: false, time: '06:45' })).resolves.toEqual({
      enabled: false,
      time: '06:45',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/briefing/settings`);
    expect(calls[0]?.init.method).toBe('PUT');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.get('content-type')).toContain('application/json');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ enabled: false, time: '06:45' });
  });

  it('garde le message du serveur pour une 400', async () => {
    const { client } = setup(() => envelope(400, 'invalid_request', INVALID_SETTINGS));

    await expectFailure(client.putSettings({ enabled: true, time: '07:30' }), {
      kind: 'server',
      status: 400,
      code: 'invalid_request',
      message: INVALID_SETTINGS,
    });
  });

  it('donne invalid-response pour une réponse non conforme au contrat', async () => {
    const { client } = setup(() => json({ enabled: 'oui' }));

    await expectFailure(client.putSettings({ enabled: true, time: '07:30' }), {
      kind: 'invalid-response',
    });
  });
});

describe('briefingApi.dayConversation', () => {
  const CONVERSATION_ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';
  const DATE_TOO_FAR = 'La date doit être celle du jour, à un jour près.';

  it('envoie POST /briefing/conversation avec le jour, et rend la discussion du jour', async () => {
    const { client, calls } = setup(() =>
      json({ conversationId: CONVERSATION_ID, written: false }),
    );

    await expect(client.dayConversation({ date: '2026-12-18' })).resolves.toEqual({
      conversationId: CONVERSATION_ID,
      written: false,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/briefing/conversation`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.get('content-type')).toContain('application/json');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ date: '2026-12-18' });
  });

  it('dit quand le briefing du jour est déjà rédigé', async () => {
    const { client } = setup(() => json({ conversationId: CONVERSATION_ID, written: true }));

    await expect(client.dayConversation({ date: '2026-12-18' })).resolves.toEqual({
      conversationId: CONVERSATION_ID,
      written: true,
    });
  });

  it('garde le message du serveur pour une 400', async () => {
    const { client } = setup(() => envelope(400, 'invalid_request', DATE_TOO_FAR));

    await expectFailure(client.dayConversation({ date: '2026-12-25' }), {
      kind: 'server',
      status: 400,
      code: 'invalid_request',
      message: DATE_TOO_FAR,
    });
  });

  it('donne invalid-response pour une réponse non conforme au contrat', async () => {
    const { client } = setup(() => json({ conversationId: 'pas-un-uuid', written: false }));

    await expectFailure(client.dayConversation({ date: '2026-12-18' }), {
      kind: 'invalid-response',
    });
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(client.dayConversation({ date: '2026-12-18' }), { kind: 'offline' });
  });
});
