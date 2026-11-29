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
  reloadOpen: jest.Mock<Promise<void>, []>;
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
  const reloadOpen = jest.fn(() => Promise.resolve());
  const store = createConversationStore({
    api: createApiClient({ getSettings, fetch: fetchMock, timers: manualTimers() }),
    reloadOpen,
  });
  return { store, requests, reloadOpen };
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
    });
  });

  it('lit la liste du serveur, la plus récemment modifiée en premier', async () => {
    const harness = setup();

    await expect(harness.store.getState().refreshList()).resolves.toBe(true);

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

    await expect(harness.store.getState().refreshList()).resolves.toBe(false);

    expect(harness.store.getState().conversations).toEqual(serverList);
    expect(harness.store.getState().error).toBe(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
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

  it('une lecture dépassée par une lecture plus récente est ignorée', async () => {
    const first = deferred();
    let reads = 0;
    const harness = setup((request) => {
      if (request.method !== 'GET') return undefined;
      reads += 1;
      return reads === 1 ? first.promise : json({ conversations: [voyage] });
    });
    const firstRead = harness.store.getState().refreshList();
    await harness.store.getState().refreshList();

    first.answer(json({ conversations: serverList }));

    await expect(firstRead).resolves.toBe(true);
    expect(ids(harness.store)).toEqual([OTHER_CONVERSATION_ID]);
  });

  it('l’échec d’une lecture dépassée n’affiche rien', async () => {
    const first = deferred();
    let reads = 0;
    const harness = setup((request) => {
      if (request.method !== 'GET') return undefined;
      reads += 1;
      return reads === 1 ? first.promise : undefined;
    });
    const firstRead = harness.store.getState().refreshList();
    await harness.store.getState().refreshList();

    first.answer(UNAUTHORIZED());

    await expect(firstRead).resolves.toBe(true);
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

    await expect(read).resolves.toBe(true);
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

    await expect(creating).resolves.toEqual(created);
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

    await expect(harness.store.getState().create()).resolves.toBeNull();

    expect(ids(harness.store)).toEqual(serverList.map((c) => c.id));
    expect(harness.store.getState().error).toBe('Trop de requêtes. Réessaie dans un instant.');
    expect(harness.store.getState().redirect).toBeNull();
  });

  it('une création réussie efface l’erreur précédente', async () => {
    let offline = true;
    const harness = setup((request) => {
      if (offline) return OFFLINE();
      return request.method === 'POST' ? json(created, 201) : undefined;
    });
    await harness.store.getState().refreshList();
    offline = false;

    await harness.store.getState().create();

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

    await expect(renaming).resolves.toBe(true);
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

    await expect(harness.store.getState().rename(OTHER_CONVERSATION_ID, title)).resolves.toBe(
      false,
    );

    expect(harness.requests.filter((r) => r.method === 'PATCH')).toEqual([]);
    expect(harness.store.getState().conversations).toEqual(serverList);
  });

  it('accepte un nom de la longueur maximale, comptée en points de code', async () => {
    const harness = setup((request) => (request.method === 'PATCH' ? json(renamed) : undefined));
    await harness.store.getState().refreshList();

    await expect(
      harness.store.getState().rename(OTHER_CONVERSATION_ID, '🙂'.repeat(MAX_TITLE_LENGTH)),
    ).resolves.toBe(true);
  });

  it('un échec garde l’ancien nom et donne le message du serveur', async () => {
    const harness = setup((request) =>
      request.method === 'PATCH'
        ? envelope(400, 'invalid_request', 'Le titre est trop long.')
        : undefined,
    );
    await harness.store.getState().refreshList();

    await expect(harness.store.getState().rename(OTHER_CONVERSATION_ID, 'Vacances')).resolves.toBe(
      false,
    );

    expect(harness.store.getState().conversations).toEqual(serverList);
    expect(harness.store.getState().error).toBe('Le titre est trop long.');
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

    await expect(removing).resolves.toBe(true);
    expect(ids(harness.store)).toEqual([CONVERSATION_ID, THIRD_ID]);
    expect(harness.requests.find((r) => r.method === 'DELETE')?.path).toBe(PATH);
    expect(countLists(harness)).toBe(1);
  });

  it('un échec garde la conversation et donne le message d’erreur', async () => {
    const harness = setup((request) => (request.method === 'DELETE' ? OFFLINE() : undefined));
    await harness.store.getState().refreshList();

    await expect(harness.store.getState().remove(OTHER_CONVERSATION_ID)).resolves.toBe(false);

    expect(harness.store.getState().conversations).toEqual(serverList);
    expect(harness.store.getState().error).toBe(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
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

    await expect(harness.store.getState().refreshList()).resolves.toBe(false);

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
    expect(harness.reloadOpen).not.toHaveBeenCalled();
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

    await expect(action(harness.store)).resolves.toBe(false);

    expect(harness.store.getState().redirect).toEqual({
      kind: 'not_found',
      conversationId: CONVERSATION_ID,
    });
    expect(harness.store.getState().error).toBe('Conversation introuvable.');
    await waitFor(() => {
      expect(ids(harness.store)).toEqual([OTHER_CONVERSATION_ID, THIRD_ID]);
    });
  });
});

describe('rafraîchissement', () => {
  it('relit la liste et la conversation ouverte', async () => {
    let updated = false;
    // A message added elsewhere to « Voyage »: it comes first.
    const touched = { ...voyage, updatedAt: '2026-11-29T15:00:00.000Z' };
    const harness = setup(() =>
      updated ? json({ conversations: [touched, recettes, untitled] }) : undefined,
    );
    await harness.store.getState().refreshList();
    updated = true;

    await harness.store.getState().refresh();

    expect(ids(harness.store)).toEqual([OTHER_CONVERSATION_ID, CONVERSATION_ID, THIRD_ID]);
    expect(harness.reloadOpen).toHaveBeenCalledTimes(1);
  });

  it('relit la conversation ouverte même si la liste ne se lit pas', async () => {
    const harness = setup(OFFLINE);

    await harness.store.getState().refresh();

    expect(harness.reloadOpen).toHaveBeenCalledTimes(1);
    expect(harness.store.getState().error).toBe(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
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

  it.each(['background', 'inactive'] as const)(
    'rafraîchit quand l’appli revient de « %s » à « active »',
    (away) => {
      const appState = fakeAppState('active');
      const onForeground = jest.fn();
      listenForeground(appState.source, onForeground);

      appState.change(away);
      expect(onForeground).not.toHaveBeenCalled();
      appState.change('active');

      expect(onForeground).toHaveBeenCalledTimes(1);
      expect(appState.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    },
  );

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
});
