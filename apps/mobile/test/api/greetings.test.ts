import { ApiError, type ApiFailure } from '../../src/api/errors';
import {
  createGreetingsClient,
  GREETINGS_TIMEOUT_MS,
  type GreetingsClient,
} from '../../src/api/greetings';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';

/** One greeting of a period, as the server sends it. */
function greeting(period: string, title: string, subtitle: string) {
  return { period, title, subtitle };
}

const RESPONSE = {
  greetings: [
    greeting('morning', 'Bonjour ! Bien dormi ?', 'De quoi veux-tu parler ?'),
    greeting('midday', 'Midi ! Une question à emporter ?', 'De quoi veux-tu parler ?'),
  ],
};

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

function setup(respond: (call: Call) => Response): { client: GreetingsClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createGreetingsClient({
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

describe('greetingsApi.list', () => {
  it('lit GET /greetings?date=… avec le code d’accès, et rend les phrases', async () => {
    const { client, calls } = setup(() => json(RESPONSE));

    await expect(client.list('2026-12-08')).resolves.toEqual(RESPONSE);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/greetings?date=2026-12-08`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('rend la liste vide du serveur telle quelle', async () => {
    const { client } = setup(() => json({ greetings: [] }));

    await expect(client.list('2026-12-08')).resolves.toEqual({ greetings: [] });
  });

  it('échoue en « invalid-response » sur une réponse illisible', async () => {
    const { client } = setup(() => json({ greetings: [{ period: 'midi', title: 42 }] }));

    await expectFailure(client.list('2026-12-08'), { kind: 'invalid-response' });
  });

  it('échoue en « offline » quand le serveur ne répond pas', async () => {
    const { client } = setup(() => {
      throw new Error('réseau coupé');
    });

    await expectFailure(client.list('2026-12-08'), { kind: 'offline' });
  });

  it('échoue en « unauthorized » sur un 401', async () => {
    const { client } = setup(() => json({ error: { code: 'unauthorized', message: 'Non.' } }, 401));

    await expectFailure(client.list('2026-12-08'), { kind: 'unauthorized' });
  });

  // Le délai de 3 s de la vérification de l'accueil (#298) est posé sur l'instance de l'appli
  // (`api/index.ts`) : c'est le test de `refreshGreetings` qui le vérifie, avec le vrai câblage.
  it('garde un délai de 3 s : la constante de la vérification ne bouge pas sans le dire', () => {
    expect(GREETINGS_TIMEOUT_MS).toBe(3_000);
  });
});
