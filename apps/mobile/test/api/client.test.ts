import { MAX_TOOL_CALLS_PER_REPLY } from '@murphy/shared';

import { createApiClient, type ApiClient, type Settings } from '../../src/api/client';
import { ApiError, type ApiFailure } from '../../src/api/errors';
import { listCard, reminderCard, timerCard } from '../fakeServer';
import { mailShowCard } from '../mailFixtures';
import { manualTimers, type ManualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';
const ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';

const conversation = {
  id: ID,
  title: 'Recette de crêpes',
  createdAt: '2026-11-29T16:39:51.300Z',
  updatedAt: '2026-11-29T16:40:02.000Z',
};
const message = {
  id: '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d',
  conversationId: ID,
  role: 'assistant',
  content: 'Bonjour !',
  status: 'complete',
  createdAt: '2026-11-29T16:40:02.000Z',
};

const JSON_TYPE = 'application/json; charset=utf-8';

function json(body: unknown, status = 200, contentType = JSON_TYPE): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });
}

function envelope(status: number, code: string, text: string): Response {
  return json({ error: { code, message: text } }, status);
}

/** The body Fastify sends by itself while the server closes, without the Murphy envelope. */
function fastify503(): Response {
  return json(
    { error: 'Service Unavailable', message: 'Service Unavailable', statusCode: 503 },
    503,
  );
}

interface Call {
  url: string;
  init: RequestInit;
}

type Responder = (call: Call) => Response | Promise<Response>;

interface Harness {
  client: ApiClient;
  calls: Call[];
  timers: ManualTimers;
}

function setup(
  respond: Responder,
  options: { settings?: () => Settings; timeoutMs?: number } = {},
): Harness {
  const calls: Call[] = [];
  const timers = manualTimers();
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createApiClient({
    getSettings: options.settings ?? (() => ({ serverUrl: BASE, accessToken: TOKEN })),
    fetch: fakeFetch,
    timers,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  return { client, calls, timers };
}

/** A response that never comes: the promise only rejects when the request is aborted. */
function hangUntilAborted({ init }: Call): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason as Error);
    });
  });
}

function headersOf(call: Call | undefined): Headers {
  return new Headers(call?.init.headers);
}

/** Waits for the promise to fail, checks the failure, and checks that the access code leaked nowhere. */
async function expectFailure(promise: Promise<unknown>, failure: ApiFailure): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('la promesse aurait dû échouer');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).failure).toEqual(failure);
  expectNoSecret(error);
}

function expectNoSecret(error: unknown): void {
  const err = error as Error;
  const ownValues = Object.getOwnPropertyNames(err).map((key) =>
    JSON.stringify((err as unknown as Record<string, unknown>)[key]),
  );
  for (const text of [JSON.stringify(err), String(err), err.message, err.stack, ...ownValues]) {
    expect(text ?? '').not.toContain(TOKEN);
  }
}

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  return settled;
}

interface MethodCase {
  name: keyof ApiClient;
  call: (client: ApiClient) => Promise<unknown>;
  method: string;
  path: string;
  body?: unknown;
  conversationRoute: boolean;
  success: () => Response;
  expected: unknown;
  /** A 2xx answer that does not match the contract. */
  nonConforming: () => Response;
}

const methods: MethodCase[] = [
  {
    name: 'health',
    call: (client) => client.health(),
    method: 'GET',
    path: '/health',
    conversationRoute: false,
    success: () => json({ status: 'ok', model: 'modele-de-test' }),
    expected: { status: 'ok', model: 'modele-de-test' },
    nonConforming: () => json({ status: 'ok', model: '' }),
  },
  {
    name: 'listConversations',
    call: (client) => client.listConversations(),
    method: 'GET',
    path: '/conversations',
    conversationRoute: false,
    success: () => json({ conversations: [conversation] }),
    expected: [conversation],
    nonConforming: () => json({ conversations: [{ ...conversation, id: 'pas-un-uuid' }] }),
  },
  {
    name: 'createConversation',
    call: (client) => client.createConversation(),
    method: 'POST',
    path: '/conversations',
    conversationRoute: false,
    success: () => json({ ...conversation, title: null }, 201),
    expected: { ...conversation, title: null },
    nonConforming: () => json({ ...conversation, title: 42 }, 201),
  },
  {
    name: 'renameConversation',
    call: (client) => client.renameConversation(ID, 'Nouveau titre'),
    method: 'PATCH',
    path: `/conversations/${ID}`,
    body: { title: 'Nouveau titre' },
    conversationRoute: true,
    success: () => json({ ...conversation, title: 'Nouveau titre' }),
    expected: { ...conversation, title: 'Nouveau titre' },
    nonConforming: () => json({ conversation }),
  },
  {
    name: 'deleteConversation',
    call: (client) => client.deleteConversation(ID),
    method: 'DELETE',
    path: `/conversations/${ID}`,
    conversationRoute: true,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ deleted: true }, 200),
  },
  {
    name: 'listMessages',
    call: (client) => client.listMessages(ID),
    method: 'GET',
    path: `/conversations/${ID}/messages`,
    conversationRoute: true,
    success: () => json({ messages: [message] }),
    expected: [message],
    nonConforming: () => json({ messages: [{ ...message, role: 'system' }] }),
  },
  {
    name: 'stopReply',
    call: (client) => client.stopReply(ID),
    method: 'POST',
    path: `/conversations/${ID}/stop`,
    conversationRoute: true,
    success: () => new Response(null, { status: 204 }),
    expected: undefined,
    nonConforming: () => json({ stopped: true }, 200),
  },
  {
    name: 'getPersonality',
    call: (client) => client.getPersonality(),
    method: 'GET',
    path: '/personality',
    conversationRoute: false,
    success: () => json({ text: 'Tu es direct et efficace.' }),
    expected: { text: 'Tu es direct et efficace.' },
    nonConforming: () => json({ text: '' }),
  },
  {
    name: 'putPersonality',
    call: (client) => client.putPersonality('Tu es direct et efficace.'),
    method: 'PUT',
    path: '/personality',
    body: { text: 'Tu es direct et efficace.' },
    conversationRoute: false,
    success: () => json({ text: 'Tu es direct et efficace.' }),
    expected: { text: 'Tu es direct et efficace.' },
    nonConforming: () => json({ text: '' }),
  },
];

it('listMessages garde la marque de la réponse que le serveur écrit encore (#526)', async () => {
  const { client } = setup(() => json({ messages: [{ ...message, replying: true }] }));

  await expect(client.listMessages(ID)).resolves.toEqual([{ ...message, replying: true }]);
});

describe.each(methods)('$name', (m) => {
  it('renvoie la réponse validée en cas de succès', async () => {
    const { client, timers } = setup(() => m.success());

    await expect(m.call(client)).resolves.toEqual(m.expected);
    expect(timers.pending()).toBe(0);
  });

  it(`envoie ${m.method} sur l’URL attendue avec le code d’accès`, async () => {
    const { client, calls } = setup(() => m.success());

    await m.call(client);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(BASE + m.path);
    expect(calls[0]?.init.method).toBe(m.method);
    expect(headersOf(calls[0]).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('refuse de suivre les redirections', async () => {
    const { client, calls } = setup(() => m.success());

    await m.call(client);

    expect(calls[0]?.init.redirect).toBe('error');
  });

  it('garde le chemin d’une adresse de base qui en a un', async () => {
    const { client, calls } = setup(() => m.success(), {
      settings: () => ({ serverUrl: 'http://h:3000/murphy', accessToken: TOKEN }),
    });

    await m.call(client);

    expect(calls[0]?.url).toBe(`http://h:3000/murphy${m.path}`);
  });

  it(m.body === undefined ? 'n’envoie aucun corps' : 'envoie un corps JSON', async () => {
    const { client, calls } = setup(() => m.success());

    await m.call(client);

    if (m.body === undefined) {
      expect(calls[0]?.init.body).toBeUndefined();
      expect(headersOf(calls[0]).has('content-type')).toBe(false);
    } else {
      expect(headersOf(calls[0]).get('content-type')).toBe('application/json');
      expect(JSON.parse(calls[0]?.init.body as string)).toEqual(m.body);
    }
  });

  it('donne unauthorized pour une 401', async () => {
    const { client, timers } = setup(() =>
      envelope(401, 'unauthorized', "Code d'accès incorrect."),
    );

    await expectFailure(m.call(client), { kind: 'unauthorized' });
    expect(timers.pending()).toBe(0);
  });

  it('traduit une 404 avec l’enveloppe d’erreur', async () => {
    const text = m.conversationRoute ? 'Conversation introuvable.' : 'Route introuvable.';
    const { client } = setup(() => envelope(404, 'not_found', text));

    await expectFailure(
      m.call(client),
      m.conversationRoute
        ? { kind: 'not_found' }
        : { kind: 'server', status: 404, code: 'not_found', message: text },
    );
  });

  it('donne offline pour une 503 sans l’enveloppe (arrêt du serveur)', async () => {
    const { client } = setup(() => fastify503());

    await expectFailure(m.call(client), { kind: 'offline' });
  });

  it('donne offline pour une erreur réseau', async () => {
    const { client, timers } = setup(() => {
      throw new TypeError('Network request failed');
    });

    await expectFailure(m.call(client), { kind: 'offline' });
    expect(timers.pending()).toBe(0);
  });

  it('donne offline quand le délai de 15 s est dépassé', async () => {
    const { client, calls, timers } = setup(hangUntilAborted);

    const promise = m.call(client);
    await Promise.resolve();
    timers.advance(14_999);

    expect(await isSettled(promise)).toBe(false);
    expect(calls[0]?.init.signal?.aborted).toBe(false);

    timers.advance(1);

    await expectFailure(promise, { kind: 'offline' });
    expect(calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('donne invalid-response pour une réponse non conforme au contrat', async () => {
    const { client, timers } = setup(() => m.nonConforming());

    await expectFailure(m.call(client), { kind: 'invalid-response' });
    expect(timers.pending()).toBe(0);
  });
});

describe('réponses du serveur', () => {
  it('donne server avec le statut, le code et le message français d’une autre erreur', async () => {
    const { client } = setup(() =>
      envelope(400, 'invalid_request', 'Le titre doit contenir entre 1 et 120 caractères.'),
    );

    await expectFailure(client.renameConversation(ID, ' '), {
      kind: 'server',
      status: 400,
      code: 'invalid_request',
      message: 'Le titre doit contenir entre 1 et 120 caractères.',
    });
  });

  it('donne server pour une personnalité hors limite', async () => {
    const { client } = setup(() =>
      envelope(400, 'invalid_request', 'La personnalité doit contenir entre 1 et 4000 caractères.'),
    );

    await expectFailure(client.putPersonality('a'.repeat(4001)), {
      kind: 'server',
      status: 400,
      code: 'invalid_request',
      message: 'La personnalité doit contenir entre 1 et 4000 caractères.',
    });
  });

  it('donne server pour une 500 avec l’enveloppe', async () => {
    const { client } = setup(() => envelope(500, 'internal', 'Erreur interne du serveur.'));

    await expectFailure(client.listConversations(), {
      kind: 'server',
      status: 500,
      code: 'internal',
      message: 'Erreur interne du serveur.',
    });
  });

  it('donne offline pour une 502 en HTML d’un proxy', async () => {
    const { client } = setup(
      () =>
        new Response('<html>Bad Gateway</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
    );

    await expectFailure(client.health(), { kind: 'offline' });
  });

  it('lit un message avec les bulles d’outils du serveur', async () => {
    const withActivity = {
      ...message,
      activity: [{ label: 'a regardé la météo à Villefictive', state: 'done' }],
    };
    const { client } = setup(() => json({ messages: [withActivity, message] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withActivity, message]);
  });

  it('garde le nom de l’outil d’une bulle', async () => {
    const withTool = {
      ...message,
      activity: [{ tool: 'datetime', label: 'a regardé l’heure', state: 'done' }],
    };
    const { client } = setup(() => json({ messages: [withTool] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withTool]);
  });

  it('garde la carte d’une action sur les listes, relue avec les messages (#277)', async () => {
    const withCard = {
      ...message,
      activity: [
        {
          tool: 'lists',
          label: 'a ajouté des éléments à « Courses »',
          state: 'done',
          list: listCard('added', 'Courses', [{ text: 'Lait' }]),
        },
      ],
    };
    const { client } = setup(() => json({ messages: [withCard] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withCard]);
  });

  it('garde les cartes d’un rappel et d’un minuteur, relues avec les messages (#283)', async () => {
    const withCards = {
      ...message,
      activity: [
        {
          tool: 'reminders',
          label: 'a créé le rappel « Sortir les poubelles »',
          state: 'done',
          reminder: reminderCard(),
        },
        { tool: 'timers', label: 'a lancé un minuteur', state: 'done', timer: timerCard() },
      ],
    };
    const { client } = setup(() => json({ messages: [withCards] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withCards]);
  });

  it('garde la carte des mails, relue avec les messages (#441)', async () => {
    const withCard = {
      ...message,
      activity: [
        { tool: 'gmail_show', label: 'a montré le mail', state: 'done', mail: mailShowCard() },
      ],
    };
    const { client } = setup(() => json({ messages: [withCard] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withCard]);
  });

  it('lit une carte des mails illisible comme absente, la bulle gardée', async () => {
    const { client } = setup(() =>
      json({
        messages: [
          {
            ...message,
            activity: [{ tool: 'gmail_show', label: 'a fait', state: 'done', mail: { mails: [] } }],
          },
        ],
      }),
    );

    const [read] = await client.listMessages(ID);

    expect(read?.activity).toEqual([{ tool: 'gmail_show', label: 'a fait', state: 'done' }]);
  });

  it('lit une carte de rappel ou de minuteur illisible comme absente, la bulle gardée', async () => {
    const { client } = setup(() =>
      json({
        messages: [
          {
            ...message,
            activity: [
              { tool: 'reminders', label: 'a fait', state: 'done', reminder: { action: 'x' } },
              { tool: 'timers', label: 'a fait', state: 'done', timer: { action: 'x' } },
            ],
          },
        ],
      }),
    );

    const [read] = await client.listMessages(ID);

    expect(read?.activity).toEqual([
      { tool: 'reminders', label: 'a fait', state: 'done' },
      { tool: 'timers', label: 'a fait', state: 'done' },
    ]);
  });

  it('lit une carte de liste illisible comme absente, la bulle gardée', async () => {
    const { client } = setup(() =>
      json({
        messages: [
          {
            ...message,
            activity: [{ tool: 'lists', label: 'a fait', state: 'done', list: { action: 'x' } }],
          },
        ],
      }),
    );

    const [read] = await client.listMessages(ID);

    expect(read?.activity).toEqual([{ tool: 'lists', label: 'a fait', state: 'done' }]);
  });

  it.each([
    ['vide', ''],
    ['avec une espace', 'web search'],
    ['qui n’est pas un texte', 7],
  ])(
    'ignore un nom d’outil illisible (%s) et garde la bulle, sans rejeter la liste',
    async (_case, tool) => {
      const { client } = setup(() =>
        json({ messages: [{ ...message, activity: [{ tool, label: 'a fait', state: 'done' }] }] }),
      );

      const [read] = await client.listMessages(ID);

      expect(read?.activity).toEqual([{ label: 'a fait', state: 'done' }]);
      expect(read?.activity?.[0]).not.toHaveProperty('tool');
    },
  );

  it('garde les MAX_TOOL_CALLS_PER_REPLY premières bulles d’une liste plus longue, comme en direct', async () => {
    const steps = Array.from({ length: MAX_TOOL_CALLS_PER_REPLY + 1 }, (_, index) => ({
      tool: 'web_search',
      label: `a cherché ${String(index + 1)}`,
      state: 'done',
    }));
    const atLimit = { ...message, activity: steps.slice(0, MAX_TOOL_CALLS_PER_REPLY) };
    const over = { ...message, activity: steps };
    const { client } = setup(() => json({ messages: [atLimit, over] }));

    const [kept, cut] = await client.listMessages(ID);

    expect(MAX_TOOL_CALLS_PER_REPLY).toBe(50);
    expect(kept?.activity).toEqual(atLimit.activity);
    expect(cut?.activity).toEqual(atLimit.activity);
    expect(cut?.content).toBe(message.content);
  });

  it('coupe la liste avant de la lire : une étape illisible au-delà de la 50ᵉ ne la fait pas jeter', async () => {
    const steps = Array.from({ length: MAX_TOOL_CALLS_PER_REPLY + 10 }, (_, index) => ({
      tool: 'web_search',
      label: index === 54 ? '' : `a cherché ${String(index + 1)}`,
      state: 'done',
    }));
    const { client } = setup(() => json({ messages: [{ ...message, activity: steps }] }));

    const [read] = await client.listMessages(ID);

    expect(read?.activity).toEqual(steps.slice(0, MAX_TOOL_CALLS_PER_REPLY));
  });

  it('lit une bulle d’outil en échec', async () => {
    const withFailure = {
      ...message,
      activity: [{ label: 'n’a pas pu regarder la météo', state: 'failed' }],
    };
    const { client } = setup(() => json({ messages: [withFailure] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withFailure]);
  });

  it.each([
    ['inconnu', 'en-pause'],
    ['absent', undefined],
    ['qui n’est pas un texte', 3],
  ])(
    'lit un état de bulle %s comme terminé, sans rejeter la liste (serveur plus récent)',
    async (_case, state) => {
      const { client } = setup(() =>
        json({
          messages: [
            { ...message, activity: [{ label: 'fait une chose nouvelle', state }] },
            message,
          ],
        }),
      );

      await expect(client.listMessages(ID)).resolves.toEqual([
        { ...message, activity: [{ label: 'fait une chose nouvelle', state: 'done' }] },
        message,
      ]);
    },
  );

  it.each([
    ['une liste illisible', 'pas une liste'],
    ['un libellé vide', [{ label: ' ', state: 'done' }]],
    ['une bulle sans libellé', [{ state: 'done' }]],
  ])(
    'lit le message sans ses bulles quand elles sont illisibles (%s), sans rejeter la liste',
    async (_case, activity) => {
      const { client } = setup(() => json({ messages: [{ ...message, activity }, message] }));

      const messages = await client.listMessages(ID);

      expect(messages).toEqual([message, message]);
      expect(messages[0]?.activity).toBeUndefined();
    },
  );

  it('lit un message avec les sources qu’il cite', async () => {
    const withSources = {
      ...message,
      sources: [{ number: 1, url: 'https://meteo.test/', title: 'Prévisions', site: 'meteo.test' }],
    };
    const { client } = setup(() => json({ messages: [withSources, message] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withSources, message]);
  });

  it('lit un message avec ses photos, dans l’ordre d’envoi', async () => {
    const photos = [
      { id: '00000000-0000-4000-8000-0000000000a2', width: 900, height: 1600 },
      { id: '00000000-0000-4000-8000-0000000000a1', width: 1600, height: 1200 },
    ];
    const withPhotos = { ...message, content: '', photos };
    const { client } = setup(() => json({ messages: [withPhotos, message] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withPhotos, message]);
  });

  it.each([
    ['une liste illisible', 'pas une liste'],
    ['une photo sans identifiant', [{ width: 10, height: 10 }]],
    [
      'une photo de taille nulle',
      [{ id: '00000000-0000-4000-8000-0000000000a1', width: 0, height: 10 }],
    ],
    [
      'plus de 3 photos',
      [1, 2, 3, 4].map((n) => ({
        id: `00000000-0000-4000-8000-0000000000a${String(n)}`,
        width: 10,
        height: 10,
      })),
    ],
  ])(
    'lit le message sans ses photos quand elles sont illisibles (%s), sans rejeter la liste',
    async (_case, photos) => {
      const { client } = setup(() => json({ messages: [{ ...message, photos }, message] }));

      const messages = await client.listMessages(ID);

      expect(messages).toEqual([message, message]);
      expect(messages[0]?.photos).toBeUndefined();
    },
  );

  it('lit un message avec ses documents, dans l’ordre d’envoi', async () => {
    const documents = [
      {
        id: '00000000-0000-4000-8000-0000000000d2',
        name: 'contrat.pdf',
        kind: 'pdf',
        bytes: 1234,
        pages: 12,
      },
      {
        id: '00000000-0000-4000-8000-0000000000d1',
        name: 'budget.xlsx',
        kind: 'sheet',
        bytes: 99,
        sheets: 3,
      },
    ];
    const withDocuments = { ...message, content: '', documents };
    const { client } = setup(() => json({ messages: [withDocuments, message] }));

    await expect(client.listMessages(ID)).resolves.toEqual([withDocuments, message]);
  });

  it.each([
    ['une liste illisible', 'pas une liste'],
    [
      'un type inconnu',
      [{ id: '00000000-0000-4000-8000-0000000000d1', name: 'a.doc', kind: 'doc', bytes: 1 }],
    ],
    [
      'un document sans nom',
      [{ id: '00000000-0000-4000-8000-0000000000d1', kind: 'pdf', bytes: 1 }],
    ],
  ])(
    'lit le message sans ses documents quand ils sont illisibles (%s), sans rejeter la liste',
    async (_case, documents) => {
      const { client } = setup(() => json({ messages: [{ ...message, documents }, message] }));

      const messages = await client.listMessages(ID);

      expect(messages).toEqual([message, message]);
      expect(messages[0]?.documents).toBeUndefined();
    },
  );

  it('donne invalid-response pour une 404 sans l’enveloppe', async () => {
    const { client } = setup(
      () => new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain' } }),
    );

    await expectFailure(client.listMessages(ID), { kind: 'invalid-response' });
  });

  it('donne unauthorized pour une 401 sans corps', async () => {
    const { client } = setup(() => new Response(null, { status: 401 }));

    await expectFailure(client.health(), { kind: 'unauthorized' });
  });

  it('donne invalid-response pour un bon JSON avec un mauvais type de contenu', async () => {
    const { client } = setup(() =>
      json({ status: 'ok', model: 'modele-de-test' }, 200, 'text/html'),
    );

    await expectFailure(client.health(), { kind: 'invalid-response' });
  });

  it('donne invalid-response pour un corps qui n’est pas du JSON', async () => {
    const { client } = setup(
      () => new Response('{"status":', { status: 200, headers: { 'content-type': JSON_TYPE } }),
    );

    await expectFailure(client.health(), { kind: 'invalid-response' });
  });

  it('donne invalid-response pour un statut de succès inattendu', async () => {
    const { client } = setup(() => json(conversation, 200));

    await expectFailure(client.createConversation(), { kind: 'invalid-response' });
  });

  it('accepte le type de contenu JSON sans charset et en majuscules', async () => {
    const { client } = setup(() =>
      json({ status: 'ok', model: 'modele-de-test' }, 200, 'Application/JSON'),
    );

    await expect(client.health()).resolves.toEqual({ status: 'ok', model: 'modele-de-test' });
  });
});

describe('validation par les schémas partagés', () => {
  it('retire un champ en trop, comme le schéma', async () => {
    const { client } = setup(() => json({ conversations: [{ ...conversation, extra: 1 }] }));

    await expect(client.listConversations()).resolves.toEqual([conversation]);
  });

  it('refuse un champ manquant', async () => {
    const withoutUpdatedAt = { id: ID, title: null, createdAt: conversation.createdAt };
    const { client } = setup(() => json({ conversations: [withoutUpdatedAt] }));

    await expectFailure(client.listConversations(), { kind: 'invalid-response' });
  });

  it('refuse une date avec un décalage horaire, comme le schéma', async () => {
    const { client } = setup(() =>
      json({ ...conversation, createdAt: '2026-11-29T17:39:51+01:00' }, 201),
    );

    await expectFailure(client.createConversation(), { kind: 'invalid-response' });
  });
});

describe('requêtes', () => {
  it('relit les réglages à chaque appel', async () => {
    let settings: Settings = { serverUrl: BASE, accessToken: TOKEN };
    const { client, calls } = setup(() => json({ status: 'ok', model: 'm' }), {
      settings: () => settings,
    });

    await client.health();
    settings = { serverUrl: 'http://autre:4000', accessToken: 'autre-code-0123456789' };
    await client.health();

    expect(calls[1]?.url).toBe('http://autre:4000/health');
    expect(headersOf(calls[1]).get('authorization')).toBe('Bearer autre-code-0123456789');
  });

  it('encode l’identifiant dans le chemin', async () => {
    const { client, calls } = setup(() => json({ messages: [] }));

    await client.listMessages('a/../b?x');

    expect(calls[0]?.url).toBe(`${BASE}/conversations/a%2F..%2Fb%3Fx/messages`);
  });

  it('respecte un délai personnalisé', async () => {
    const { client, timers } = setup(hangUntilAborted, { timeoutMs: 100 });

    const promise = client.health();
    await Promise.resolve();
    timers.advance(100);

    await expectFailure(promise, { kind: 'offline' });
  });

  it('applique aussi le délai à la lecture du corps', async () => {
    const { client, timers } = setup(
      ({ init }) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init.signal?.addEventListener('abort', () => {
                controller.error(init.signal?.reason);
              });
            },
          }),
          { status: 200, headers: { 'content-type': JSON_TYPE } },
        ),
    );

    const promise = client.health();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    timers.advance(15_000);

    await expectFailure(promise, { kind: 'offline' });
  });

  it('donne offline si la connexion coupe pendant la lecture du corps', async () => {
    const { client } = setup(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError('connexion réinitialisée'));
            },
          }),
          { status: 200, headers: { 'content-type': JSON_TYPE } },
        ),
    );

    await expectFailure(client.health(), { kind: 'offline' });
  });

  it('donne offline quand fetch refuse une redirection', async () => {
    const { client } = setup(() => {
      throw new TypeError('Redirect was not allowed');
    });

    await expectFailure(client.health(), { kind: 'offline' });
  });

  it('donne offline, sans laisser passer l’erreur brute, si les réglages sont illisibles', async () => {
    const { client, calls, timers } = setup(() => json({ status: 'ok', model: 'm' }), {
      settings: () => {
        throw new Error(`stockage illisible : ${TOKEN}`);
      },
    });

    await expectFailure(client.health(), { kind: 'offline' });
    expect(calls).toHaveLength(0);
    expect(timers.pending()).toBe(0);
  });

  it('accepte un type de contenu JSON entouré d’espaces', async () => {
    const { client } = setup(() =>
      json({ status: 'ok', model: 'm' }, 200, ' application/json ; charset=utf-8'),
    );

    await expect(client.health()).resolves.toEqual({ status: 'ok', model: 'm' });
  });
});

describe('minuteries par défaut', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function defaultClient(respond: Responder): ApiClient {
    return createApiClient({
      getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
      fetch: async (input, init = {}) => {
        await Promise.resolve();
        return respond({ url: input as string, init });
      },
    });
  }

  it('ne laisse aucune minuterie en attente après un succès', async () => {
    const client = defaultClient(() => json({ status: 'ok', model: 'm' }));

    await expect(client.health()).resolves.toEqual({ status: 'ok', model: 'm' });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('abandonne la requête au bout de 15 000 ms', async () => {
    const client = defaultClient(hangUntilAborted);

    const promise = client.health();
    await jest.advanceTimersByTimeAsync(14_999);
    expect(await isSettled(promise)).toBe(false);
    await jest.advanceTimersByTimeAsync(1);

    await expectFailure(promise, { kind: 'offline' });
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('le code d’accès ne fuit jamais', () => {
  it('ni par une erreur réseau qui le contiendrait', async () => {
    const { client } = setup(() => {
      throw new Error(`échec avec Bearer ${TOKEN}`);
    });

    await expectFailure(client.health(), { kind: 'offline' });
  });

  it('ni par un message du serveur qui le renverrait', async () => {
    const { client } = setup(() => envelope(400, 'invalid_request', `Code ${TOKEN} refusé.`));

    await expectFailure(client.health(), {
      kind: 'server',
      status: 400,
      code: 'invalid_request',
      message: 'Code •••• refusé.',
    });
  });

  it('ni par un corps illisible qui le contiendrait', async () => {
    const { client } = setup(() => json({ status: 'ok', model: TOKEN, extra: TOKEN }, 201));

    await expectFailure(client.health(), { kind: 'invalid-response' });
  });

  it('ni dans l’URL', async () => {
    const { client, calls } = setup(() => json({ status: 'ok', model: 'm' }));

    await client.health();

    expect(calls[0]?.url).not.toContain(TOKEN);
  });
});

describe('envoi d’une photo', () => {
  const PHOTO_ID = '5d1f8c2a-3b4e-4f6a-8b7c-9d0e1f2a3b4c';
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

  it('envoie le JPEG brut sur /photos avec le code d’accès, et rend la photo reçue', async () => {
    const { client, calls, timers } = setup(() =>
      json({ id: PHOTO_ID, width: 1600, height: 1200 }, 201),
    );

    await expect(client.uploadPhoto(jpeg)).resolves.toEqual({
      id: PHOTO_ID,
      width: 1600,
      height: 1200,
    });
    expect(calls[0]?.url).toBe(`${BASE}/photos`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBe(jpeg);
    expect(headersOf(calls[0]).get('content-type')).toBe('image/jpeg');
    expect(headersOf(calls[0]).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.init.redirect).toBe('error');
    expect(timers.pending()).toBe(0);
  });

  it.each([
    [413, 'invalid_request', 'Requête invalide.'],
    [415, 'invalid_request', 'La photo doit être envoyée en image/jpeg.'],
    [400, 'invalid_request', 'La photo doit être un fichier JPEG valide.'],
    [507, 'internal', 'Le disque du serveur est plein : la photo n’a pas pu être enregistrée.'],
  ] as const)('traduit une %i du serveur avec son message', async (status, code, text) => {
    const { client } = setup(() => envelope(status, code, text));

    await expectFailure(client.uploadPhoto(jpeg), {
      kind: 'server',
      status,
      code,
      message: text,
    });
  });

  it('donne invalid-response pour une réponse qui n’est pas une photo', async () => {
    const { client } = setup(() => json({ id: 'pas-un-uuid', width: 1, height: 1 }, 201));

    await expectFailure(client.uploadPhoto(jpeg), { kind: 'invalid-response' });
  });

  it('laisse 60 s à l’envoi, plus qu’aux autres requêtes', async () => {
    const { client, calls, timers } = setup(hangUntilAborted);

    const promise = client.uploadPhoto(jpeg);
    await Promise.resolve();
    timers.advance(59_999);
    expect(await isSettled(promise)).toBe(false);

    timers.advance(1);
    await expectFailure(promise, { kind: 'offline' });
    expect(calls[0]?.init.signal?.aborted).toBe(true);
  });

  it('abandonne l’envoi quand son signal est levé', async () => {
    const { client, calls, timers } = setup(hangUntilAborted);
    const controller = new AbortController();

    const promise = client.uploadPhoto(jpeg, controller.signal);
    await Promise.resolve();
    controller.abort();

    await expectFailure(promise, { kind: 'offline' });
    expect(calls[0]?.init.signal?.aborted).toBe(true);
    expect(timers.pending()).toBe(0);
  });

  it('n’envoie rien quand son signal est déjà levé', async () => {
    const { client, calls } = setup(() => json({ id: PHOTO_ID, width: 1, height: 1 }, 201));
    const controller = new AbortController();
    controller.abort();

    await expectFailure(client.uploadPhoto(jpeg, controller.signal), { kind: 'offline' });
    expect(calls).toHaveLength(0);
  });
});

describe('envoi d’un document', () => {
  const DOCUMENT_ID = '6e2f9d3b-4c5f-4a7b-9c8d-0e1f2a3b4c5d';
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
  const stored = { id: DOCUMENT_ID, name: 'contrat été.pdf', kind: 'pdf', bytes: 5, pages: 1 };

  it('envoie le fichier brut sur /documents, son nom encodé dans x-document-name', async () => {
    const { client, calls, timers } = setup(() => json(stored, 201));

    await expect(client.uploadDocument(bytes, 'contrat été.pdf')).resolves.toEqual(stored);
    expect(calls[0]?.url).toBe(`${BASE}/documents`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBe(bytes);
    expect(headersOf(calls[0]).get('content-type')).toBe('application/octet-stream');
    expect(headersOf(calls[0]).get('x-document-name')).toBe('contrat%20%C3%A9t%C3%A9.pdf');
    expect(headersOf(calls[0]).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.init.redirect).toBe('error');
    expect(timers.pending()).toBe(0);
  });

  it.each([
    [413, 'invalid_request', 'Ce document dépasse 20 Mo.'],
    [
      415,
      'invalid_request',
      'Ce type de fichier n’est pas pris en charge (PDF, Word, tableur ou texte).',
    ],
    [
      400,
      'invalid_request',
      'Ce PDF est protégé par un mot de passe : Murphy ne peut pas le lire.',
    ],
    [503, 'internal', 'Murphy lit déjà plusieurs documents : réessaie dans un instant.'],
  ] as const)('traduit une %i du serveur avec son message', async (status, code, text) => {
    const { client } = setup(() => envelope(status, code, text));

    await expectFailure(client.uploadDocument(bytes, 'a.pdf'), {
      kind: 'server',
      status,
      code,
      message: text,
    });
  });

  it('donne invalid-response pour une réponse qui n’est pas un document', async () => {
    const { client } = setup(() => json({ ...stored, kind: 'image' }, 201));

    await expectFailure(client.uploadDocument(bytes, 'a.pdf'), { kind: 'invalid-response' });
  });

  it('laisse 2 minutes à l’envoi et à la lecture du document', async () => {
    const { client, timers } = setup(hangUntilAborted);

    const promise = client.uploadDocument(bytes, 'a.pdf');
    await Promise.resolve();
    timers.advance(119_999);
    expect(await isSettled(promise)).toBe(false);

    timers.advance(1);
    await expectFailure(promise, { kind: 'offline' });
  });

  it('abandonne l’envoi quand son signal est levé', async () => {
    const { client, calls } = setup(hangUntilAborted);
    const controller = new AbortController();

    const promise = client.uploadDocument(bytes, 'a.pdf', controller.signal);
    await Promise.resolve();
    controller.abort();

    await expectFailure(promise, { kind: 'offline' });
    expect(calls[0]?.init.signal?.aborted).toBe(true);
  });
});
