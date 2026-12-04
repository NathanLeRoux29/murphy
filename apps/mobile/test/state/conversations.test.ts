import { MAX_TITLE_LENGTH, type Conversation } from '@murphy/shared';
import { waitFor } from '@testing-library/react-native';
import type { AppStateStatus } from 'react-native';

import { createApiClient, type Settings } from '../../src/api/client';
import {
  createConversationStore,
  displayTitle,
  listenForeground,
  type ConversationStore,
  type ForegroundSource,
} from '../../src/state/conversations';
import {
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  envelope,
  json,
  serve,
  type Request,
} from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';
import { manualTimers } from '../timers';

const BASE = TEST_SETTINGS.serverUrl;
const THIRD_ID = '3c9e5a71-2b4d-4f60-8a1c-5e7d9b0f2a43';
const NEW_ID = 'a1b2c3d4-e5f6-4789-8abc-def012345678';

/** A conversation updated at `updatedAt` (created at `createdAt`, by default the same time). */
function conv(
  id: string,
  title: string | null,
  updatedAt: string,
  createdAt: string = updatedAt,
): Conversation {
  return { id, title, createdAt, updatedAt };
}

const recettes = conv(CONVERSATION_ID, 'Recettes', '2026-11-29T12:00:00.000Z');
const voyage = conv(OTHER_CONVERSATION_ID, 'Voyage', '2026-11-29T11:00:00.000Z');
const untitled = conv(THIRD_ID, null, '2026-11-29T10:00:00.000Z');
/** As the server lists them: the most recently updated first. */
const serverList = [recettes, voyage, untitled];

interface Harness {
  store: ConversationStore;
  requests: Request[];
}

type Answer = Response | Promise<Response> | undefined;

/**
 * A store wired to a fake server holding `serverList`. `handler` answers first; `undefined`
 * falls back to the default server.
 */
function setup(handler?: (request: Request) => Answer): Harness {
  const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  const getSettings = (): Settings => TEST_SETTINGS;
  const requests = serve(fetchMock, BASE, (request) => {
    const answer = handler?.(request);
    if (answer !== undefined) return answer;
    if (request.method === 'GET' && request.path === '/conversations')
      return json({ conversations: serverList });
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
  const store = createConversationStore({
    api: createApiClient({ getSettings, fetch: fetchMock, timers: manualTimers() }),
  });
  return { store, requests };
}

/** The ids of the listed conversations, in order. */
function ids(store: ConversationStore): string[] {
  return store.getState().conversations.map((c) => c.id);
}

function countLists(harness: Harness): number {
  return harness.requests.filter((r) => r.method === 'GET' && r.path === '/conversations').length;
}

/** A request answered by hand: `answer` resolves it. */
function deferred(): { promise: Promise<Response>; answer: (response: Response) => void } {
  let answer: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

const OFFLINE_MESSAGE = 'Murphy fait dodo : impossible de joindre le serveur.';
const OFFLINE_RESULT = { ok: false, failure: { kind: 'offline' }, message: OFFLINE_MESSAGE };
const UNAUTHORIZED = () => envelope(401, 'unauthorized', "Code d'accès incorrect.");
const NOT_FOUND = () => envelope(404, 'not_found', 'Conversation introuvable.');
const OFFLINE = () => Promise.reject(new TypeError('Network request failed'));

describe('liste', () => {
  it('n’a rien lu au départ', () => {
    const { store } = setup();

    expect(store.getState()).toMatchObject({
      conversations: [],
      loaded: false,
      error: null,
      redirect: null,
      connectivity: 'online',
    });
  });

  it('lit la liste du serveur, la plus récemment modifiée en premier', async () => {
    const harness = setup();

    await expect(harness.store.getState().refreshList()).resolves.toEqual({
      ok: true,
      value: serverList,
    });

    expect(harness.store.getState().conversations).toEqual(serverList);
    expect(harness.store.getState().loaded).toBe(true);
    expect(harness.store.getState().error).toBeNull();
  });

  it('trie comme le serveur : date de modification, puis de création, puis identifiant', async () => {
    const same = '2026-11-29T09:00:00.000Z';
    const older = conv(NEW_ID, 'Ancienne', '2026-11-28T09:00:00.000Z');
    const createdFirst = conv(CONVERSATION_ID, 'A', same, '2026-11-29T08:00:00.000Z');
    const createdLast = conv(OTHER_CONVERSATION_ID, 'B', same, '2026-11-29T08:30:00.000Z');
    // Same dates, spelled without milliseconds: the greater id first, as `ORDER BY id DESC`.
    const sameShort = '2026-11-29T09:00:00Z';
    const tieLow = conv(
      '0a000000-0000-4000-8000-000000000000',
      'C',
      sameShort,
      '2026-11-29T08:00:00Z',
    );
    const tieHigh = conv(
      'f0000000-0000-4000-8000-000000000000',
      'D',
      sameShort,
      '2026-11-29T08:00:00Z',
    );
    // Another precision of the same instant: dates are compared as instants, not as text.
    const newest = conv(THIRD_ID, 'Récente', '2026-11-29T09:00:00.5Z');
    const harness = setup(() =>
      json({ conversations: [older, tieLow, createdFirst, newest, tieHigh, createdLast] }),
    );

    await harness.store.getState().refreshList();

    expect(ids(harness.store)).toEqual([
      THIRD_ID,
      OTHER_CONVERSATION_ID,
      tieHigh.id,
      CONVERSATION_ID,
      tieLow.id,
      NEW_ID,
    ]);
  });

  it('un échec garde la liste affichée et donne le message d’erreur', async () => {
    let offline = false;
    const harness = setup(() => (offline ? OFFLINE() : undefined));
    await harness.store.getState().refreshList();
    offline = true;

    await expect(harness.store.getState().refreshList()).resolves.toEqual(OFFLINE_RESULT);

    expect(harness.store.getState().conversations).toEqual(serverList);
    expect(harness.store.getState().error).toBe(OFFLINE_MESSAGE);
    expect(harness.store.getState().redirect).toBeNull();
  });

  it('une lecture réussie efface l’erreur précédente', async () => {
    let offline = true;
    const harness = setup(() => (offline ? OFFLINE() : undefined));
    await harness.store.getState().refreshList();
    offline = false;

    await harness.store.getState().refreshList();

    expect(harness.store.getState().error).toBeNull();
    expect(harness.store.getState().loaded).toBe(true);
  });

  it('une lecture demandée pendant une autre, sans changement ici, la partage : un seul GET', async () => {
    const answer = deferred();
    const harness = setup(() => answer.promise);

    const first = harness.store.getState().refreshList();
    const second = harness.store.getState().refreshList();
    answer.answer(json({ conversations: serverList }));

    expect(second).toBe(first);
    await expect(second).resolves.toEqual({ ok: true, value: serverList });
    expect(countLists(harness)).toBe(1);
  });

  it('une lecture demandée après la fin de la précédente relit le serveur', async () => {
    const harness = setup();

    await harness.store.getState().refreshList();
    await harness.store.getState().refreshList();

    expect(countLists(harness)).toBe(2);
  });

  it('une lecture dépassée attend la plus récente, et rend sa liste', async () => {
    const first = deferred();
    const second = deferred();
    let reads = 0;
    const created = conv(NEW_ID, null, '2026-11-29T13:00:00.000Z');
    const harness = setup((request) => {
      if (request.method === 'POST') return json(created, 201);
      reads += 1;
      return reads === 1 ? first.promise : second.promise;
    });
    const firstRead = harness.store.getState().refreshList();
    await waitFor(() => {
      expect(reads).toBe(1);
    });
    // A change made here: the next read cannot share the first one.
    await harness.store.getState().create();
    const secondRead = harness.store.getState().refreshList();
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    let firstDone = false;
    void firstRead.then(() => {
      firstDone = true;
    });

    first.answer(json({ conversations: serverList }));
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(firstDone).toBe(false);
    // The answer of the first read is not shown: only the created conversation is listed.
    expect(ids(harness.store)).toEqual([NEW_ID]);

    second.answer(json({ conversations: [created, voyage] }));

    const expected = { ok: true, value: [created, voyage] };
    await expect(firstRead).resolves.toEqual(expected);
    await expect(secondRead).resolves.toEqual(expected);
    expect(ids(harness.store)).toEqual([NEW_ID, OTHER_CONVERSATION_ID]);
  });

  it('l’échec d’une lecture dépassée n’affiche rien', async () => {
    const first = deferred();
    let reads = 0;
    const harness = setup(() => {
      reads += 1;
      return reads === 1 ? first.promise : undefined;
    });
    const firstRead = harness.store.getState().refreshList();
    await waitFor(() => {
      expect(reads).toBe(1);
    });
    harness.store.getState().applyTitle(THIRD_ID, 'Jardin');
    await harness.store.getState().refreshList();

    first.answer(UNAUTHORIZED());

    await expect(firstRead).resolves.toMatchObject({ ok: true });
    expect(harness.store.getState().error).toBeNull();
    expect(harness.store.getState().redirect).toBeNull();
  });

  it('une lecture commencée avant une création est refaite : la nouvelle conversation reste', async () => {
    const first = deferred();
    let reads = 0;
    const created = conv(NEW_ID, null, '2026-11-29T13:00:00.000Z');
    const harness = setup((request) => {
      if (request.method === 'POST') return json(created, 201);
      reads += 1;
      return reads === 1 ? first.promise : json({ conversations: [created, ...serverList] });
    });
    const read = harness.store.getState().refreshList();
    await waitFor(() => {
      expect(reads).toBe(1);
    });
    await harness.store.getState().create();

    first.answer(json({ conversations: serverList }));

    await expect(read).resolves.toMatchObject({ ok: true });
    expect(countLists(harness)).toBe(2);
    expect(ids(harness.store)).toEqual([NEW_ID, ...serverList.map((c) => c.id)]);
  });

  it('une lecture commencée avant un titre est refaite : le titre reste', async () => {
    const first = deferred();
    let reads = 0;
    const titled = { ...untitled, title: 'Jardin' };
    const harness = setup(() => {
      reads += 1;
      return reads === 1 ? first.promise : json({ conversations: [recettes, voyage, titled] });
    });
    const read = harness.store.getState().refreshList();
    await waitFor(() => {
      expect(reads).toBe(1);
    });
    harness.store.getState().applyTitle(THIRD_ID, 'Jardin');

    first.answer(json({ conversations: serverList }));

    await read;
    expect(countLists(harness)).toBe(2);
    expect(harness.store.getState().conversations.at(-1)?.title).toBe('Jardin');
  });
});

describe('création', () => {
  const created = conv(NEW_ID, null, '2026-11-29T13:00:00.000Z');

  it('attend la réponse du serveur, puis place la conversation en tête de liste', async () => {
    const answer = deferred();
    const harness = setup((request) => (request.method === 'POST' ? answer.promise : undefined));
    await harness.store.getState().refreshList();

    const creating = harness.store.getState().create();
    await waitFor(() => {
      expect(harness.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    });
    expect(ids(harness.store)).toEqual(serverList.map((c) => c.id));

    answer.answer(json(created, 201));

    await expect(creating).resolves.toEqual({ ok: true, value: created });
    expect(ids(harness.store)).toEqual([NEW_ID, ...serverList.map((c) => c.id)]);
    expect(harness.requests.find((r) => r.method === 'POST')?.path).toBe('/conversations');
    expect(countLists(harness)).toBe(1);
  });

  it('un échec laisse la liste telle quelle et donne le message du serveur', async () => {
    const harness = setup((request) =>
      request.method === 'POST'
        ? envelope(429, 'rate_limited', 'Trop de requêtes. Réessaie dans un instant.')
        : undefined,
    );
    await harness.store.getState().refreshList();

    await expect(harness.store.getState().create()).resolves.toEqual({
      ok: false,
      failure: {
        kind: 'server',
        status: 429,
        code: 'rate_limited',
        message: 'Trop de requêtes. Réessaie dans un instant.',
      },
      message: 'Trop de requêtes. Réessaie dans un instant.',
    });

    expect(ids(harness.store)).toEqual(serverList.map((c) => c.id));
    expect(harness.store.getState().redirect).toBeNull();
  });

  it('l’échec d’une action est rendu à qui l’a demandée : l’erreur de la liste n’y touche pas', async () => {
    let offline = false;
    const harness = setup((request) => {
      if (request.method === 'GET') return undefined;
      return offline ? OFFLINE() : json(created, 201);
    });
    await harness.store.getState().refreshList();
    offline = true;

    await expect(harness.store.getState().create()).resolves.toEqual(OFFLINE_RESULT);
    // Only a read of the list sets or clears the error of the list.
    expect(harness.store.getState().error).toBeNull();
    offline = false;
    await harness.store.getState().refreshList();
    expect(harness.store.getState().error).toBeNull();
  });
});

describe('renommage', () => {
  const PATH = `/conversations/${OTHER_CONVERSATION_ID}`;
  const renamed = { ...voyage, title: 'Vacances', updatedAt: '2026-11-29T14:00:00.000Z' };

  it('attend la réponse du serveur, puis change le nom et remonte la conversation', async () => {
    const answer = deferred();
    const harness = setup((request) => (request.method === 'PATCH' ? answer.promise : undefined));
    await harness.store.getState().refreshList();

    const renaming = harness.store.getState().rename(OTHER_CONVERSATION_ID, 'Vacances');
    await waitFor(() => {
      expect(harness.requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
    });
    expect(harness.store.getState().conversations[1]?.title).toBe('Voyage');

    answer.answer(json(renamed));

    await expect(renaming).resolves.toEqual({ ok: true, value: renamed });
    expect(harness.store.getState().conversations[0]).toEqual(renamed);
    expect(ids(harness.store)).toEqual([OTHER_CONVERSATION_ID, CONVERSATION_ID, THIRD_ID]);
    expect(harness.requests.find((r) => r.method === 'PATCH')).toMatchObject({
      path: PATH,
      body: { title: 'Vacances' },
    });
    expect(countLists(harness)).toBe(1);
  });

  it('envoie le nom nettoyé de ses espaces', async () => {
    const harness = setup((request) => (request.method === 'PATCH' ? json(renamed) : undefined));
    await harness.store.getState().refreshList();

    await harness.store.getState().rename(OTHER_CONVERSATION_ID, '  Vacances \n');

    expect(harness.requests.find((r) => r.method === 'PATCH')?.body).toEqual({
      title: 'Vacances',
    });
  });

  it.each([
    ['vide', '   '],
    ['trop long', 'a'.repeat(MAX_TITLE_LENGTH + 1)],
    ['trop long en points de code', '🙂'.repeat(MAX_TITLE_LENGTH + 1)],
  ])('refuse un nom %s sans appeler le serveur', async (_case, title) => {
    const harness = setup();
    await harness.store.getState().refreshList();

    await expect(harness.store.getState().rename(OTHER_CONVERSATION_ID, title)).resolves.toEqual({
      ok: false,
      failure: null,
      // The message the server gives for the same title.
      message: 'Le titre doit contenir entre 1 et 120 caractères.',
    });

    expect(harness.requests.filter((r) => r.method === 'PATCH')).toEqual([]);
    expect(harness.store.getState().conversations).toEqual(serverList);
  });

  it('accepte un nom de la longueur maximale, comptée en points de code', async () => {
    const harness = setup((request) => (request.method === 'PATCH' ? json(renamed) : undefined));
    await harness.store.getState().refreshList();

    await expect(
      harness.store.getState().rename(OTHER_CONVERSATION_ID, '🙂'.repeat(MAX_TITLE_LENGTH)),
    ).resolves.toMatchObject({ ok: true });
  });

  it('un échec garde l’ancien nom et donne le message du serveur', async () => {
    const harness = setup((request) =>
      request.method === 'PATCH'
        ? envelope(400, 'invalid_request', 'Le titre est trop long.')
        : undefined,
    );
    await harness.store.getState().refreshList();

    await expect(
      harness.store.getState().rename(OTHER_CONVERSATION_ID, 'Vacances'),
    ).resolves.toMatchObject({ ok: false, message: 'Le titre est trop long.' });

    expect(harness.store.getState().conversations).toEqual(serverList);
    expect(harness.store.getState().error).toBeNull();
  });
});

describe('suppression', () => {
  const PATH = `/conversations/${OTHER_CONVERSATION_ID}`;

  it('attend la réponse du serveur, puis retire la conversation', async () => {
    const answer = deferred();
    const harness = setup((request) => (request.method === 'DELETE' ? answer.promise : undefined));
    await harness.store.getState().refreshList();

    const removing = harness.store.getState().remove(OTHER_CONVERSATION_ID);
    await waitFor(() => {
      expect(harness.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    });
    expect(ids(harness.store)).toContain(OTHER_CONVERSATION_ID);

    answer.answer(new Response(null, { status: 204 }));

    await expect(removing).resolves.toEqual({ ok: true, value: null });
    expect(ids(harness.store)).toEqual([CONVERSATION_ID, THIRD_ID]);
    expect(harness.requests.find((r) => r.method === 'DELETE')?.path).toBe(PATH);
    expect(countLists(harness)).toBe(1);
  });

  it('un échec garde la conversation et donne le message d’erreur', async () => {
    const harness = setup((request) => (request.method === 'DELETE' ? OFFLINE() : undefined));
    await harness.store.getState().refreshList();

    await expect(harness.store.getState().remove(OTHER_CONVERSATION_ID)).resolves.toEqual(
      OFFLINE_RESULT,
    );

    expect(harness.store.getState().conversations).toEqual(serverList);
    expect(harness.store.getState().error).toBeNull();
  });
});

describe('titre', () => {
  it('un titre reçu change le nom sans relire la liste ni changer l’ordre', async () => {
    const harness = setup();
    await harness.store.getState().refreshList();

    harness.store.getState().applyTitle(THIRD_ID, 'Jardin');

    expect(harness.store.getState().conversations).toEqual([
      recettes,
      voyage,
      { ...untitled, title: 'Jardin' },
    ]);
    expect(countLists(harness)).toBe(1);
  });

  it('ne recrée que la conversation qui change', async () => {
    const harness = setup();
    await harness.store.getState().refreshList();
    const before = harness.store.getState().conversations;

    harness.store.getState().applyTitle(THIRD_ID, 'Jardin');

    const after = harness.store.getState().conversations;
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe(before[1]);
  });

  it('ignore le titre d’une conversation qui en a déjà un : un renommage reste', async () => {
    const harness = setup();
    await harness.store.getState().refreshList();

    harness.store.getState().applyTitle(CONVERSATION_ID, 'Titre automatique');

    expect(harness.store.getState().conversations).toEqual(serverList);
  });

  it('le titre d’une conversation absente de la liste ne change rien', async () => {
    const harness = setup();
    await harness.store.getState().refreshList();

    harness.store.getState().applyTitle(NEW_ID, 'Ailleurs');

    expect(harness.store.getState().conversations).toEqual(serverList);
  });

  it('« Nouvelle discussion » pour une conversation sans titre, ou inconnue', () => {
    expect(displayTitle(untitled)).toBe('Nouvelle discussion');
    expect(displayTitle(undefined)).toBe('Nouvelle discussion');
    expect(displayTitle(recettes)).toBe('Recettes');
  });
});

describe('code d’accès refusé', () => {
  it('à la lecture de la liste : demande les Réglages', async () => {
    const harness = setup(UNAUTHORIZED);

    await expect(harness.store.getState().refreshList()).resolves.toEqual({
      ok: false,
      failure: { kind: 'unauthorized' },
      message: "Code d'accès incorrect.",
    });

    expect(harness.store.getState().redirect).toEqual({ kind: 'unauthorized' });
    expect(harness.store.getState().error).toBe("Code d'accès incorrect.");
  });

  it.each([
    ['création', (store: ConversationStore) => store.getState().create()],
    ['renommage', (store: ConversationStore) => store.getState().rename(CONVERSATION_ID, 'Nom')],
    ['suppression', (store: ConversationStore) => store.getState().remove(CONVERSATION_ID)],
  ])('à la %s : demande les Réglages', async (_case, action) => {
    const harness = setup((request) => (request.method === 'GET' ? undefined : UNAUTHORIZED()));
    await harness.store.getState().refreshList();

    await action(harness.store);

    expect(harness.store.getState().redirect).toEqual({ kind: 'unauthorized' });
    expect(harness.store.getState().conversations).toEqual(serverList);
  });

  it('venu d’un autre appel (les messages) : demande aussi les Réglages', () => {
    const harness = setup();

    harness.store.getState().reportFailure({ kind: 'unauthorized' }, CONVERSATION_ID);

    expect(harness.store.getState().redirect).toEqual({ kind: 'unauthorized' });
    expect(harness.requests).toEqual([]);
  });

  it('« clearRedirect » oublie la redirection demandée', () => {
    const harness = setup();
    harness.store.getState().reportFailure({ kind: 'unauthorized' }, null);

    harness.store.getState().clearRedirect();

    expect(harness.store.getState().redirect).toBeNull();
  });

  it.each([
    ['hors ligne', { kind: 'offline' }],
    ['réponse illisible', { kind: 'invalid-response' }],
    [
      'erreur du serveur',
      { kind: 'server', status: 409, code: 'conflict', message: 'Une réponse est déjà en cours.' },
    ],
  ] as const)('un autre échec (%s) ne demande rien et ne relit rien', (_case, failure) => {
    const harness = setup();

    harness.store.getState().reportFailure(failure, CONVERSATION_ID);

    expect(harness.store.getState().redirect).toBeNull();
    expect(harness.requests).toEqual([]);
  });
});

describe('conversation introuvable', () => {
  it('venue des messages : demande le retour à l’accueil pour cette conversation et relit la liste', async () => {
    let deleted = false;
    const harness = setup(() =>
      deleted ? json({ conversations: [voyage, untitled] }) : undefined,
    );
    await harness.store.getState().refreshList();
    deleted = true;

    harness.store.getState().reportFailure({ kind: 'not_found' }, CONVERSATION_ID);

    expect(harness.store.getState().redirect).toEqual({
      kind: 'not_found',
      conversationId: CONVERSATION_ID,
    });
    await waitFor(() => {
      expect(ids(harness.store)).toEqual([OTHER_CONVERSATION_ID, THIRD_ID]);
    });
  });

  it.each([
    ['renommage', (store: ConversationStore) => store.getState().rename(CONVERSATION_ID, 'Nom')],
    ['suppression', (store: ConversationStore) => store.getState().remove(CONVERSATION_ID)],
  ])('au %s : relit la liste et demande le retour à l’accueil', async (_case, action) => {
    let deleted = false;
    const harness = setup((request) => {
      if (request.method !== 'GET') return NOT_FOUND();
      return deleted ? json({ conversations: [voyage, untitled] }) : undefined;
    });
    await harness.store.getState().refreshList();
    deleted = true;

    await expect(action(harness.store)).resolves.toEqual({
      ok: false,
      failure: { kind: 'not_found' },
      message: 'Conversation introuvable.',
    });

    expect(harness.store.getState().redirect).toEqual({
      kind: 'not_found',
      conversationId: CONVERSATION_ID,
    });
    await waitFor(() => {
      expect(ids(harness.store)).toEqual([OTHER_CONVERSATION_ID, THIRD_ID]);
    });
  });
});

describe('connexion au serveur', () => {
  it('un échec « hors ligne » de la liste passe hors ligne, une lecture réussie en ligne', async () => {
    let offline = true;
    const harness = setup(() => (offline ? OFFLINE() : undefined));

    await harness.store.getState().refreshList();
    expect(harness.store.getState().connectivity).toBe('offline');
    offline = false;
    await harness.store.getState().refreshList();

    expect(harness.store.getState().connectivity).toBe('online');
  });

  it.each([
    ['création', (store: ConversationStore) => store.getState().create()],
    ['renommage', (store: ConversationStore) => store.getState().rename(CONVERSATION_ID, 'Nom')],
    ['suppression', (store: ConversationStore) => store.getState().remove(CONVERSATION_ID)],
  ])('%s : hors ligne sur un échec du réseau, en ligne sur un succès', async (_case, action) => {
    let offline = true;
    const harness = setup((request) => {
      if (offline) return OFFLINE();
      if (request.method === 'POST') return json(conv(NEW_ID, null, '2026-11-29T13:00:00Z'), 201);
      if (request.method === 'PATCH') return json({ ...recettes, title: 'Nom' });
      if (request.method === 'DELETE') return new Response(null, { status: 204 });
      return undefined;
    });

    await action(harness.store);
    expect(harness.store.getState().connectivity).toBe('offline');
    offline = false;
    await action(harness.store);

    expect(harness.store.getState().connectivity).toBe('online');
  });

  it('les autres stores le signalent aussi : « reportFailure » et « reportSuccess »', () => {
    const harness = setup();

    harness.store.getState().reportFailure({ kind: 'offline' }, CONVERSATION_ID);
    expect(harness.store.getState().connectivity).toBe('offline');
    harness.store.getState().reportSuccess();

    expect(harness.store.getState().connectivity).toBe('online');
  });

  it.each([
    ['code refusé', { kind: 'unauthorized' }],
    ['conversation introuvable', { kind: 'not_found' }],
    [
      'erreur du serveur',
      { kind: 'server', status: 409, code: 'conflict', message: 'Une réponse est déjà en cours.' },
    ],
  ] as const)('un échec où le serveur a répondu (%s) repasse en ligne', (_case, failure) => {
    const harness = setup(() => json({ conversations: [] }));
    harness.store.getState().reportFailure({ kind: 'offline' }, null);

    harness.store.getState().reportFailure(failure, null);

    expect(harness.store.getState().connectivity).toBe('online');
  });

  it('une réponse illisible ne change pas l’état de la connexion : rien ne dit que c’est le serveur', () => {
    const harness = setup(() => json({ conversations: [] }));
    harness.store.getState().reportFailure({ kind: 'offline' }, null);

    harness.store.getState().reportFailure({ kind: 'invalid-response' }, null);

    expect(harness.store.getState().connectivity).toBe('offline');
  });
});

describe('retour au premier plan', () => {
  /** A stand-in for React Native's `AppState`: the test sends the changes of state. */
  function fakeAppState(initial: AppStateStatus) {
    const listeners = new Set<(state: AppStateStatus) => void>();
    const remove = jest.fn();
    const addEventListener = jest.fn(
      (_type: 'change', listener: (state: AppStateStatus) => void) => {
        listeners.add(listener);
        return {
          remove: () => {
            remove();
            listeners.delete(listener);
          },
        };
      },
    );
    const source: ForegroundSource = { currentState: initial, addEventListener };
    return {
      source,
      addEventListener,
      remove,
      change(state: AppStateStatus) {
        for (const listener of listeners) listener(state);
      },
    };
  }

  it('rafraîchit quand l’appli revient de l’arrière-plan (« background ») à « active »', () => {
    const appState = fakeAppState('active');
    const onForeground = jest.fn();
    listenForeground(appState.source, onForeground);

    appState.change('background');
    expect(onForeground).not.toHaveBeenCalled();
    appState.change('active');

    expect(onForeground).toHaveBeenCalledTimes(1);
    expect(appState.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
  });

  it('ne rafraîchit pas de « inactive » à « active » (centre de contrôle, Face ID sur iOS)', () => {
    const appState = fakeAppState('active');
    const onForeground = jest.fn();
    listenForeground(appState.source, onForeground);

    appState.change('inactive');
    appState.change('active');
    appState.change('inactive');
    appState.change('active');

    expect(onForeground).not.toHaveBeenCalled();
  });

  it('après un retour, « inactive » puis « active » ne rafraîchit pas une seconde fois', () => {
    const appState = fakeAppState('active');
    const onForeground = jest.fn();
    listenForeground(appState.source, onForeground);

    appState.change('background');
    appState.change('active');
    appState.change('inactive');
    appState.change('active');

    expect(onForeground).toHaveBeenCalledTimes(1);
  });

  it('rafraîchit une fois après un passage par l’arrière-plan, même via « inactive »', () => {
    const appState = fakeAppState('active');
    const onForeground = jest.fn();
    listenForeground(appState.source, onForeground);

    appState.change('inactive');
    appState.change('background');
    appState.change('inactive');
    appState.change('active');

    expect(onForeground).toHaveBeenCalledTimes(1);
  });

  it('rafraîchit aussi si l’appli était déjà en arrière-plan à l’abonnement', () => {
    const appState = fakeAppState('background');
    const onForeground = jest.fn();
    listenForeground(appState.source, onForeground);

    appState.change('active');

    expect(onForeground).toHaveBeenCalledTimes(1);
  });

  it('ne rafraîchit pas sur un « active » répété, ni au lancement (« unknown »)', () => {
    const active = fakeAppState('active');
    const launching = fakeAppState('unknown');
    const onForeground = jest.fn();
    listenForeground(active.source, onForeground);
    listenForeground(launching.source, onForeground);

    active.change('active');
    launching.change('active');

    expect(onForeground).not.toHaveBeenCalled();
  });

  it('chaque retour rafraîchit une fois', () => {
    const appState = fakeAppState('active');
    const onForeground = jest.fn();
    listenForeground(appState.source, onForeground);

    appState.change('background');
    appState.change('active');
    appState.change('inactive');
    appState.change('background');
    appState.change('active');

    expect(onForeground).toHaveBeenCalledTimes(2);
  });

  it('la fonction rendue arrête l’écoute', () => {
    const appState = fakeAppState('active');
    const onForeground = jest.fn();
    const stop = listenForeground(appState.source, onForeground);

    stop();
    appState.change('background');
    appState.change('active');

    expect(appState.remove).toHaveBeenCalledTimes(1);
    expect(onForeground).not.toHaveBeenCalled();
  });

  it('prévient aussi du passage en arrière-plan, une fois par passage', () => {
    const appState = fakeAppState('active');
    const onForeground = jest.fn();
    const onBackground = jest.fn();
    listenForeground(appState.source, onForeground, onBackground);

    appState.change('inactive');
    expect(onBackground).not.toHaveBeenCalled();
    appState.change('background');
    appState.change('background');
    expect(onBackground).toHaveBeenCalledTimes(1);
    appState.change('active');
    appState.change('background');

    expect(onBackground).toHaveBeenCalledTimes(2);
    expect(onForeground).toHaveBeenCalledTimes(1);
  });
});
