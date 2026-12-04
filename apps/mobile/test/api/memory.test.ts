import { ApiError, type ApiFailure } from '../../src/api/errors';
import { attemptMemoryChange, createMemoryClient, type MemoryClient } from '../../src/api/memory';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const FACT_ID = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const EVENT_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const OTHER_EVENT_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const CONVERSATION_ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';

const fact = {
  id: FACT_ID,
  text: 'Habite à Grenoble',
  origin: 'said',
  createdAt: '2026-12-03T10:00:00.000Z',
  updatedAt: '2026-12-03T10:00:00.000Z',
  conversationId: CONVERSATION_ID,
  conversationTitle: 'Marchés du samedi',
};
const manualFact = { ...fact, origin: 'manual', conversationId: null, conversationTitle: null };
const savedEvent = {
  id: EVENT_ID,
  kind: 'saved',
  factId: FACT_ID,
  text: 'Habite à Grenoble',
  undone: true,
};
const forgottenEvent = {
  id: OTHER_EVENT_ID,
  kind: 'forgotten',
  factId: '7b6a5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d',
  text: 'Lit surtout le soir',
  undone: true,
  reason: 'make_room',
  replacedBy: FACT_ID,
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

function setup(respond: (call: Call) => Response): { client: MemoryClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createMemoryClient({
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

interface RouteCase {
  name: keyof MemoryClient;
  call: (client: MemoryClient) => Promise<unknown>;
  method: string;
  path: string;
  body?: unknown;
  success: () => Response;
  expected: unknown;
  nonConforming: () => Response;
}

const routes: RouteCase[] = [
  {
    name: 'listFacts',
    call: (client) => client.listFacts(),
    method: 'GET',
    path: '/memory',
    success: () => json({ facts: [fact, manualFact] }),
    expected: [fact, manualFact],
    nonConforming: () => json({ facts: 'abîmé' }),
  },
  {
    name: 'addFact',
    call: (client) => client.addFact('Habite à Grenoble'),
    method: 'POST',
    path: '/memory',
    body: { text: 'Habite à Grenoble' },
    success: () => json(manualFact, 201),
    expected: manualFact,
    nonConforming: () => json({ ...manualFact, origin: 'guessed' }, 201),
  },
  {
    name: 'correctFact',
    call: (client) => client.correctFact(FACT_ID, 'Habite à Annecy'),
    method: 'PATCH',
    path: `/memory/${FACT_ID}`,
    body: { text: 'Habite à Annecy' },
    success: () => json({ ...fact, text: 'Habite à Annecy' }),
    expected: { ...fact, text: 'Habite à Annecy' },
    nonConforming: () => json({ fact }),
  },
  {
    name: 'deleteFact',
    call: (client) => client.deleteFact(FACT_ID),
    method: 'DELETE',
    path: `/memory/${FACT_ID}`,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ deleted: true }),
  },
  {
    name: 'clearMemory',
    call: (client) => client.clearMemory(),
    method: 'DELETE',
    path: '/memory',
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ cleared: true }),
  },
  {
    name: 'undoEvent',
    call: (client) => client.undoEvent(EVENT_ID),
    method: 'POST',
    path: `/memory/events/${EVENT_ID}/undo`,
    success: () => json({ events: [savedEvent, forgottenEvent] }),
    expected: [savedEvent, forgottenEvent],
    nonConforming: () => json({ undone: true }),
  },
];

describe.each(routes)('$name', (route) => {
  it(`envoie ${route.method} ${route.path} avec le code d’accès`, async () => {
    const { client, calls } = setup(() => route.success());

    await expect(route.call(client)).resolves.toEqual(route.expected);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(BASE + route.path);
    expect(calls[0]?.init.method).toBe(route.method);
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    if (route.body === undefined) {
      expect(calls[0]?.init.body).toBeUndefined();
    } else {
      expect(JSON.parse(calls[0]?.init.body as string)).toEqual(route.body);
    }
  });

  it('donne unauthorized pour une 401', async () => {
    const { client } = setup(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));

    await expectFailure(route.call(client), { kind: 'unauthorized' });
  });

  it('garde le message du serveur pour une 404 : ce n’est pas une conversation', async () => {
    const { client } = setup(() => envelope(404, 'not_found', 'Fait introuvable.'));

    await expectFailure(route.call(client), {
      kind: 'server',
      status: 404,
      code: 'not_found',
      message: 'Fait introuvable.',
    });
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(route.call(client), { kind: 'offline' });
  });

  it('donne invalid-response pour une réponse non conforme au contrat', async () => {
    const { client } = setup(() => route.nonConforming());

    await expectFailure(route.call(client), { kind: 'invalid-response' });
  });
});

describe('client de la mémoire', () => {
  it('écarte un fait illisible de la fiche et garde les autres', async () => {
    const { client } = setup(() =>
      json({ facts: [fact, { ...fact, id: 'pas-un-uuid' }, manualFact] }),
    );

    await expect(client.listFacts()).resolves.toEqual([fact, manualFact]);
  });

  it('encode l’identifiant dans le chemin', async () => {
    const { client, calls } = setup(() => new Response(null, { status: 204 }));

    await client.deleteFact('a/b?c');

    expect(calls[0]?.url).toBe(`${BASE}/memory/a%2Fb%3Fc`);
  });

  it('encode aussi l’identifiant d’un événement', async () => {
    const { client, calls } = setup(() => json({ events: [] }));

    await client.undoEvent('a/b');

    expect(calls[0]?.url).toBe(`${BASE}/memory/events/a%2Fb/undo`);
  });

  it('garde le message d’une fiche pleine (409)', async () => {
    const message =
      "Ta fiche est pleine. Pour ajouter un fait à la main, supprime d'abord un fait.";
    const { client } = setup(() => envelope(409, 'conflict', message));

    await expectFailure(client.addFact('Joue au tennis'), {
      kind: 'server',
      status: 409,
      code: 'conflict',
      message,
    });
  });
});

describe('changement envoyé au serveur', () => {
  const notFound = new ApiError({
    kind: 'server',
    status: 404,
    code: 'not_found',
    message: 'Fait introuvable.',
  });

  it('réussi : rien à dire', async () => {
    await expect(attemptMemoryChange(() => Promise.resolve())).resolves.toEqual({ ok: true });
  });

  it('refusé : le message du serveur', async () => {
    const conflict = new ApiError({
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Ce fait a changé depuis : l’annulation n’est plus possible.',
    });

    await expect(attemptMemoryChange(() => Promise.reject(conflict))).resolves.toEqual({
      ok: false,
      message: 'Ce fait a changé depuis : l’annulation n’est plus possible.',
    });
  });

  it('une autre erreur compte comme un serveur injoignable', async () => {
    await expect(
      attemptMemoryChange(() => Promise.reject(new TypeError('Network request failed'))),
    ).resolves.toEqual({
      ok: false,
      message: 'Murphy fait dodo : impossible de joindre le serveur.',
    });
  });

  it('un 404 garde le message du serveur, et prévient', async () => {
    const onNotFound = jest.fn();

    await expect(
      attemptMemoryChange(() => Promise.reject(notFound), { onNotFound }),
    ).resolves.toEqual({ ok: false, message: 'Fait introuvable.' });
    expect(onNotFound).toHaveBeenCalledTimes(1);
  });

  it('un 404 peut être dit autrement', async () => {
    await expect(
      attemptMemoryChange(() => Promise.reject(notFound), {
        notFoundMessage: 'Ce fait n’est plus dans ta mémoire.',
      }),
    ).resolves.toEqual({ ok: false, message: 'Ce fait n’est plus dans ta mémoire.' });
  });
});
