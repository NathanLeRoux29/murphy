import { createAppUpdatesClient, type AppUpdatesClient } from '../../src/api/appUpdates';
import { ApiError, type ApiFailure } from '../../src/api/errors';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const RELEASE = { version: '0.1.262', versionCode: 262, size: 38_000_000, sha256: 'a'.repeat(64) };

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

function setup(respond: (call: Call) => Response): { client: AppUpdatesClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createAppUpdatesClient({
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
}

describe('appUpdatesApi.latest', () => {
  it('lit GET /app/latest avec le code d’accès, et rend la dernière version', async () => {
    const { client, calls } = setup(() => json({ ...RELEASE, commit: 'f'.repeat(40) }));
    expect(await client.latest()).toEqual(RELEASE);
    expect(calls[0]?.url).toBe(`${BASE}/app/latest`);
    expect(calls[0]?.init.method).toBe('GET');
    expect((calls[0]?.init.headers as Record<string, string>)['authorization']).toBe(
      `Bearer ${TOKEN}`,
    );
  });

  it('rend null quand le serveur n’a aucune version (404)', async () => {
    const { client } = setup(() =>
      json({ error: { code: 'not_found', message: 'Aucune version.' } }, 404),
    );
    expect(await client.latest()).toBeNull();
  });

  it('refuse une version illisible', async () => {
    const { client } = setup(() => json({ ...RELEASE, version: '../0.1.262' }));
    await expectFailure(client.latest(), { kind: 'invalid-response' });
  });

  it('échoue hors de portée, ou quand le code est refusé', async () => {
    await expectFailure(
      setup(() => {
        throw new Error('réseau');
      }).client.latest(),
      { kind: 'offline' },
    );
    await expectFailure(
      setup(() => json({ error: { code: 'unauthorized', message: 'Non.' } }, 401)).client.latest(),
      { kind: 'unauthorized' },
    );
  });
});

describe('appUpdatesApi.apk', () => {
  it('donne l’adresse de l’APK d’une version et l’en-tête du code d’accès', () => {
    const { client } = setup(() => json({}));
    expect(client.apk(262)).toEqual({
      url: `${BASE}/app/apk/262`,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
  });
});
