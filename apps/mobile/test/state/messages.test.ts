import { MAX_MESSAGE_LENGTH, type Message, type StreamEvent } from '@murphy/shared';
import { waitFor } from '@testing-library/react-native';

import { createApiClient, type Settings } from '../../src/api/client';
import type { StreamDeps } from '../../src/api/stream';
import {
  activityFromServer,
  createMessageStore,
  DELTA_FLUSH_MS,
  type MessageStore,
  type MessageStoreDeps,
} from '../../src/state/messages';
import {
  ASSISTANT_ID,
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  USER_ID,
  conversation,
  delta,
  done,
  envelope,
  fakeStream,
  hang,
  json,
  message,
  serve,
  start,
  type FakeStream,
  type Handler,
  type Request,
} from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';
import { manualTimers, type ManualTimers } from '../timers';

const BASE = TEST_SETTINGS.serverUrl;
const OFFLINE_ERROR = () => Promise.reject(new TypeError('Network request failed'));
const MESSAGES_PATH = `/conversations/${CONVERSATION_ID}/messages`;

interface Harness {
  store: MessageStore;
  timers: ManualTimers;
  requests: Request[];
  /** The SSE answers given so far, in order. */
  streams: FakeStream[];
  /** Each title a stream brought, with its conversation. */
  onTitle: jest.MockedFunction<NonNullable<MessageStoreDeps['onTitle']>>;
  /** Each failure of a call to the server, with its conversation. */
  onFailure: jest.MockedFunction<NonNullable<MessageStoreDeps['onFailure']>>;
  /** Each call to the server that succeeded. */
  onSuccess: jest.MockedFunction<NonNullable<MessageStoreDeps['onSuccess']>>;
}

const history = [message('user', 'Une recette de crêpes ?'), message('assistant', 'Voici…')];

/**
 * A store wired to a fake server. By default, the conversation holds `history`, and each send
 * opens a stream that the test feeds by hand. `handler` answers first; `undefined` falls back.
 */
function setup(handler?: (request: Request) => Response | Promise<Response> | undefined): Harness {
  const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  const timers = manualTimers();
  const streams: FakeStream[] = [];
  const getSettings = (): Settings => TEST_SETTINGS;
  const fallback: Handler = (request) => {
    if (request.method === 'GET' && request.path === '/conversations')
      return json({
        conversations: [conversation(CONVERSATION_ID), conversation(OTHER_CONVERSATION_ID, null)],
      });
    if (request.method === 'GET' && request.path.endsWith('/messages'))
      return json({ messages: request.path === MESSAGES_PATH ? history : [] });
    if (
      request.method === 'POST' &&
      (request.path.endsWith('/messages') || request.path.endsWith('/messages/retry'))
    ) {
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    }
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  };
  const requests = serve(fetchMock, BASE, (request) => handler?.(request) ?? fallback(request));
  const stream: StreamDeps = {
    getSettings,
    fetch: fetchMock,
    sleep: () => Promise.resolve(),
    timers,
  };
  const onTitle: Harness['onTitle'] = jest.fn();
  const onFailure: Harness['onFailure'] = jest.fn();
  const onSuccess: Harness['onSuccess'] = jest.fn();
  const store = createMessageStore({
    api: createApiClient({ getSettings, fetch: fetchMock, timers }),
    stream,
    timers,
    onTitle,
    onFailure,
    onSuccess,
  });
  return { store, timers, requests, streams, onTitle, onFailure, onSuccess };
}

/** The messages as shown, in order: role, text and status. */
function shown(store: MessageStore): [string, string, string][] {
  const { keys, messages } = store.getState();
  return keys.map((key) => {
    const item = messages[key];
    if (item === undefined) throw new Error(`Clé sans message : ${key}`);
    return [item.role, item.content, item.status];
  });
}

async function openConversation(harness: Harness): Promise<void> {
  await harness.store.getState().open(CONVERSATION_ID);
}

/** Sends `text` and waits until the server stream is open. */
async function sendAndConnect(harness: Harness, text = 'Et des gaufres ?'): Promise<FakeStream> {
  const count = harness.streams.length;
  expect(harness.store.getState().send(text)).toBe(true);
  await waitFor(() => {
    expect(harness.streams).toHaveLength(count + 1);
  });
  const stream = harness.streams[count];
  if (stream === undefined) throw new Error('Flux absent');
  return stream;
}

function countRequests(harness: Harness, method: string, path: string): number {
  return harness.requests.filter((r) => r.method === method && r.path === path).length;
}

describe('ouverture d’une conversation', () => {
  it('charge les messages dans l’ordre du serveur, sans lire la liste des conversations', async () => {
    const harness = setup();

    await openConversation(harness);

    const state = harness.store.getState();
    expect(state.conversationId).toBe(CONVERSATION_ID);
    expect(state.loaded).toBe(true);
    // Le titre appartient à la liste des conversations (state/conversations.ts).
    expect(state).not.toHaveProperty('title');
    expect(countRequests(harness, 'GET', '/conversations')).toBe(0);
    expect(state.keys).toEqual(history.map((m) => m.id));
    expect(shown(harness.store)).toEqual([
      ['user', 'Une recette de crêpes ?', 'complete'],
      ['assistant', 'Voici…', 'complete'],
    ]);
    expect(state.messages[history[0]?.id ?? '']).toMatchObject({ id: history[0]?.id });
  });

  it('charge une conversation encore vide', async () => {
    const harness = setup();

    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(harness.store.getState().keys).toEqual([]);
    expect(harness.store.getState().loaded).toBe(true);
  });

  it('affiche le message d’erreur quand le serveur est injoignable', async () => {
    const harness = setup(() => Promise.reject(new TypeError('Network request failed')));

    await openConversation(harness);

    const state = harness.store.getState();
    expect(state.loaded).toBe(false);
    expect(state.error).toBe('Murphy fait dodo : impossible de joindre le serveur.');
    expect(harness.onFailure).toHaveBeenCalledWith({ kind: 'offline' }, CONVERSATION_ID);
  });

  it('signale le refus du code d’accès, avec la conversation, pour ouvrir les Réglages', async () => {
    const harness = setup(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));

    await openConversation(harness);

    expect(harness.onFailure).toHaveBeenCalledTimes(1);
    expect(harness.onFailure).toHaveBeenCalledWith({ kind: 'unauthorized' }, CONVERSATION_ID);
    expect(harness.store.getState().error).toBe("Code d'accès incorrect.");
    expect(harness.store.getState()).not.toHaveProperty('redirect');
  });

  it('signale chaque lecture réussie (le serveur est joignable), pas les échecs', async () => {
    let offline = false;
    const harness = setup(() => (offline ? OFFLINE_ERROR() : undefined));

    await openConversation(harness);
    expect(harness.onSuccess).toHaveBeenCalledTimes(1);
    offline = true;
    await harness.store.getState().reload();

    expect(harness.onSuccess).toHaveBeenCalledTimes(1);
    expect(harness.onFailure).toHaveBeenCalledWith({ kind: 'offline' }, CONVERSATION_ID);
  });

  it('signale une conversation qui n’existe plus, avec son identifiant', async () => {
    const harness = setup((request) =>
      request.path === MESSAGES_PATH
        ? envelope(404, 'not_found', 'Conversation introuvable.')
        : undefined,
    );

    await openConversation(harness);

    expect(harness.onFailure).toHaveBeenCalledWith({ kind: 'not_found' }, CONVERSATION_ID);
  });

  it('ignore la réponse d’une conversation quittée entre-temps', async () => {
    let answerFirst: (response: Response) => void = () => undefined;
    const harness = setup((request) =>
      request.path === MESSAGES_PATH
        ? new Promise<Response>((resolve) => {
            answerFirst = resolve;
          })
        : undefined,
    );
    const first = harness.store.getState().open(CONVERSATION_ID);
    await waitFor(() => {
      expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(1);
    });

    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    answerFirst(json({ messages: history }));
    await first;

    expect(harness.store.getState().conversationId).toBe(OTHER_CONVERSATION_ID);
    expect(harness.store.getState().keys).toEqual([]);
  });

  it('« reload » relit les messages de la conversation ouverte', async () => {
    const harness = setup();
    await openConversation(harness);

    await harness.store.getState().reload();

    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(2);
    expect(harness.store.getState().loaded).toBe(true);
    expect(harness.store.getState().error).toBeNull();
  });

  it('« reload » pendant une réponse ne fait rien : la bulle en cours reste', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(2);
    });
    harness.timers.advance(DELTA_FLUSH_MS);

    await harness.store.getState().reload();
    await tick();

    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(1);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Bien ', 'streaming']);
    expect(harness.store.getState().replying).toBe(true);
  });

  it('« reload » sans conversation ouverte ne fait rien', async () => {
    const harness = setup();

    await harness.store.getState().reload();

    expect(harness.requests).toEqual([]);
  });

  it('« reload » après un échec d’ouverture recharge la conversation et efface l’erreur', async () => {
    let offline = true;
    const harness = setup(() =>
      offline ? Promise.reject(new TypeError('Network request failed')) : undefined,
    );
    await openConversation(harness);
    offline = false;

    await harness.store.getState().reload();

    expect(harness.store.getState().loaded).toBe(true);
    expect(harness.store.getState().error).toBeNull();
    expect(harness.store.getState().keys).toEqual(history.map((m) => m.id));
    expect(countRequests(harness, 'GET', '/conversations')).toBe(0);
  });
});

describe('envoi d’un message', () => {
  it('affiche tout de suite le message nettoyé, puis la réponse de Murphy au fil des deltas', async () => {
    const harness = setup();
    await openConversation(harness);

    const stream = await sendAndConnect(harness, '  Et des gaufres ?\n');

    expect(shown(harness.store).slice(2)).toEqual([
      ['user', 'Et des gaufres ?', 'complete'],
      ['assistant', '', 'streaming'],
    ]);
    expect(harness.store.getState().replying).toBe(true);
    const post = harness.requests.find((r) => r.method === 'POST');
    expect(post).toMatchObject({ path: MESSAGES_PATH, body: { content: 'Et des gaufres ?' } });

    stream.push(start, delta('Bien '), delta('sûr !'));
    await waitFor(() => {
      expect(harness.timers.pending()).toBeGreaterThan(0);
    });
    harness.timers.advance(DELTA_FLUSH_MS);

    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Bien sûr !', 'streaming']);
  });

  it('un delta toutes les 20 ms : le texte grandit environ toutes les 50 ms, pas à chaque delta', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start);
    await waitFor(() => {
      expect(harness.store.getState().messages[keyOfLast(harness.store)]?.id).toBe(ASSISTANT_ID);
    });
    const lastText = () => shown(harness.store).at(-1)?.[1] ?? '';
    /** The times (ms) at which the text changed, and the text at each of them. */
    const changes: [number, string][] = [];
    let previous = lastText();

    // Pendant 200 ms, un delta toutes les 20 ms ; l'horloge avance de 10 ms en 10 ms.
    for (let time = 0; time < 200; time += 10) {
      if (time % 20 === 0) {
        stream.push(delta(`${String(time)};`));
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
      harness.timers.advance(10);
      const text = lastText();
      if (text !== previous) changes.push([time + 10, text]);
      previous = text;
    }

    // Le premier regroupement part du premier delta (0 ms) et se vide à 50 ms ; chacun des
    // suivants part du premier delta qui suit le vidage précédent.
    expect(changes).toEqual([
      [50, '0;20;40;'],
      [110, '0;20;40;60;80;100;'],
      [170, '0;20;40;60;80;100;120;140;160;'],
    ]);
    const gaps = changes.slice(1).map(([time], index) => time - (changes[index]?.[0] ?? 0));
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(50);
  });

  it('regroupe les deltas : rien ne change avant la fin de l’intervalle', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));
    await waitFor(() => {
      expect(harness.store.getState().messages[keyOfLast(harness.store)]?.id).toBe(ASSISTANT_ID);
    });
    const before = harness.store.getState();

    stream.push(delta('sûr '), delta('!'));
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    harness.timers.advance(DELTA_FLUSH_MS - 1);

    expect(harness.store.getState().messages).toBe(before.messages);
    // Une seule minuterie de regroupement, quel que soit le nombre de deltas (plus celle
    // d'inactivité du flux).
    expect(harness.timers.pending()).toBe(2);
    harness.timers.advance(1);
    expect(shown(harness.store).at(-1)?.[1]).toBe('Bien sûr !');
  });

  it('ne recrée que le message qui change : les autres et la liste des clés restent les mêmes', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));
    await waitFor(() => {
      expect(harness.timers.pending()).toBeGreaterThan(0);
    });
    harness.timers.advance(DELTA_FLUSH_MS);
    const before = harness.store.getState();

    stream.push(delta('sûr !'));
    await waitFor(() => {
      expect(harness.timers.pending()).toBeGreaterThan(0);
    });
    harness.timers.advance(DELTA_FLUSH_MS);

    const after = harness.store.getState();
    expect(after.keys).toBe(before.keys);
    const last = keyOfLast(harness.store);
    expect(after.messages[last]).not.toBe(before.messages[last]);
    for (const key of after.keys.filter((k) => k !== last)) {
      expect(after.messages[key]).toBe(before.messages[key]);
    }
  });

  it('retient les identifiants envoyés par « start »', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start);

    await waitFor(() => {
      const { keys, messages } = harness.store.getState();
      expect(keys.slice(-2).map((key) => messages[key]?.id)).toEqual([USER_ID, ASSISTANT_ID]);
    });
  });

  it('réactive l’envoi dès « done », sans attendre le titre ni la fin du flux', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('Bien sûr !'), done);

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Bien sûr !', 'complete']);
    expect(stream.aborted()).toBe(false);
  });

  it('transmet le titre reçu après « done », avec sa conversation', async () => {
    const harness = setup();
    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('Oui.'), done, { type: 'title', title: 'Gaufres' });
    stream.close();

    await waitFor(() => {
      expect(harness.onTitle).toHaveBeenCalledWith(OTHER_CONVERSATION_ID, 'Gaufres');
    });
    expect(harness.onTitle).toHaveBeenCalledTimes(1);
    expect(harness.timers.pending()).toBe(0);
  });

  it('accepte un deuxième envoi pendant que le premier attend son titre', async () => {
    const harness = setup();
    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    const first = await sendAndConnect(harness, 'Premier');
    first.push(start, delta('Un.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });

    const second = await sendAndConnect(harness, 'Second');
    first.push({ type: 'title', title: 'Deux questions' });
    first.close();
    second.push(start, delta('Deux.'));
    await waitFor(() => {
      expect(harness.onTitle).toHaveBeenCalledWith(OTHER_CONVERSATION_ID, 'Deux questions');
    });
    await waitFor(() => {
      expect(harness.timers.pending()).toBeGreaterThan(0);
    });
    harness.timers.advance(DELTA_FLUSH_MS);

    // La fin du premier flux ne touche ni l'envoi en cours, ni la bulle du second.
    expect(harness.store.getState().replying).toBe(true);
    expect(shown(harness.store)).toEqual([
      ['user', 'Premier', 'complete'],
      ['assistant', 'Un.', 'complete'],
      ['user', 'Second', 'complete'],
      ['assistant', 'Deux.', 'streaming'],
    ]);
  });

  it.each([
    ['vide', ''],
    ['fait d’espaces', ' \n\t '],
    ['trop long', 'a'.repeat(MAX_MESSAGE_LENGTH + 1)],
    ['trop long en emojis', '😀'.repeat(MAX_MESSAGE_LENGTH + 1)],
  ])('refuse un message %s', async (_case, text) => {
    const harness = setup();
    await openConversation(harness);

    expect(harness.store.getState().send(text)).toBe(false);

    expect(harness.store.getState().keys).toHaveLength(history.length);
    expect(harness.store.getState().replying).toBe(false);
  });

  it('accepte un message de la longueur maximale, comptée en points de code', async () => {
    const harness = setup();
    await openConversation(harness);

    expect(harness.store.getState().send('😀'.repeat(MAX_MESSAGE_LENGTH))).toBe(true);
  });

  it('refuse un envoi pendant une réponse', async () => {
    const harness = setup();
    await openConversation(harness);
    await sendAndConnect(harness);

    expect(harness.store.getState().send('Encore ?')).toBe(false);
    expect(harness.store.getState().keys).toHaveLength(history.length + 2);
  });

  it('refuse un envoi tant que la conversation n’est pas chargée', async () => {
    const harness = setup(() => Promise.reject(new TypeError('Network request failed')));
    await openConversation(harness);

    expect(harness.store.getState().send('Bonjour')).toBe(false);
    expect(harness.requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('refuse un envoi sans conversation ouverte', () => {
    const harness = setup();

    expect(harness.store.getState().send('Bonjour')).toBe(false);
    expect(harness.requests).toEqual([]);
  });

  it('efface l’erreur précédente à l’envoi suivant', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, {
      type: 'error',
      code: 'llm_error',
      message: 'Murphy a rencontré un problème. Réessaie.',
    });
    await waitFor(() => {
      expect(harness.store.getState().error).not.toBeNull();
    });

    await sendAndConnect(harness, 'Encore ?');

    expect(harness.store.getState().error).toBeNull();
  });
});

describe('premier message d’une conversation créée ici', () => {
  const NEW_ID = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
  const NEW_MESSAGES_PATH = `/conversations/${NEW_ID}/messages`;

  it('ouvre la conversation sans lire ses messages et y envoie le texte nettoyé', async () => {
    const harness = setup();

    expect(harness.store.getState().sendFirst(NEW_ID, '  Bonjour Murphy\n')).toBe(true);

    const state = harness.store.getState();
    expect(state.conversationId).toBe(NEW_ID);
    expect(state.loaded).toBe(true);
    expect(state.replying).toBe(true);
    expect(shown(harness.store)).toEqual([
      ['user', 'Bonjour Murphy', 'complete'],
      ['assistant', '', 'streaming'],
    ]);
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });
    expect(harness.requests).toEqual([
      expect.objectContaining({
        method: 'POST',
        path: NEW_MESSAGES_PATH,
        body: { content: 'Bonjour Murphy' },
      }),
    ]);
  });

  it('applique les événements du flux à la nouvelle conversation, du premier au dernier', async () => {
    const harness = setup();
    harness.store.getState().sendFirst(NEW_ID, 'Bonjour');
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });

    harness.streams[0]?.push(start, delta('Salut !'), done);

    await waitFor(() => {
      expect(shown(harness.store)).toEqual([
        ['user', 'Bonjour', 'complete'],
        ['assistant', 'Salut !', 'complete'],
      ]);
    });
    const [userKey = ''] = harness.store.getState().keys;
    expect(harness.store.getState().messages[userKey]?.id).toBe(USER_ID);
    expect(harness.store.getState().replying).toBe(false);
    expect(countRequests(harness, 'GET', NEW_MESSAGES_PATH)).toBe(0);
  });

  it('arrête la réponse de la conversation ouverte avant, et oublie ses messages', async () => {
    const harness = setup();
    await openConversation(harness);
    const previous = await sendAndConnect(harness);

    expect(harness.store.getState().sendFirst(NEW_ID, 'Bonjour')).toBe(true);

    expect(previous.aborted()).toBe(true);
    expect(shown(harness.store)).toEqual([
      ['user', 'Bonjour', 'complete'],
      ['assistant', '', 'streaming'],
    ]);
    await waitFor(() => {
      expect(harness.streams).toHaveLength(2);
    });
    expect(harness.store.getState().replying).toBe(true);
  });

  it.each([
    ['vide', '   '],
    ['trop long', 'a'.repeat(MAX_MESSAGE_LENGTH + 1)],
  ])('refuse un texte %s, sans rien ouvrir ni envoyer', async (_label, text) => {
    const harness = setup();
    await openConversation(harness);
    const before = harness.requests.length;

    expect(harness.store.getState().sendFirst(NEW_ID, text)).toBe(false);

    expect(harness.store.getState().conversationId).toBe(CONVERSATION_ID);
    expect(harness.requests).toHaveLength(before);
  });
});

describe('connexion au serveur', () => {
  it('signale un flux ouvert par le serveur dès « start »', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    harness.onSuccess.mockClear();

    stream.push(start);

    await waitFor(() => {
      expect(harness.onSuccess).toHaveBeenCalledTimes(1);
    });
  });

  it('ne signale rien quand l’envoi échoue avant le flux', async () => {
    const harness = setup((request) => (request.method === 'POST' ? OFFLINE_ERROR() : undefined));
    await openConversation(harness);
    harness.onSuccess.mockClear();

    harness.store.getState().send('Et des gaufres ?');

    await waitFor(() => {
      expect(harness.onFailure).toHaveBeenCalledWith({ kind: 'offline' }, CONVERSATION_ID);
    });
    // The read that follows an `offline` failure succeeds: only it is reported.
    await waitFor(() => {
      expect(harness.store.getState().messages).not.toEqual({});
    });
    expect(harness.onSuccess.mock.calls.length).toBeLessThanOrEqual(1);
  });
});

describe('fin d’une réponse', () => {
  it('stop : garde le texte partiel, marqué interrompu, et réactive l’envoi', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));
    await waitFor(() => {
      expect(harness.store.getState().messages[keyOfLast(harness.store)]?.id).toBe(ASSISTANT_ID);
    });

    harness.store.getState().stop();

    expect(stream.aborted()).toBe(true);
    expect(harness.store.getState().replying).toBe(false);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Bien ', 'interrupted']);
    expect(harness.timers.pending()).toBe(0);
  });

  it('stop avant « start » : retire la réponse vide et relit les messages', async () => {
    const harness = setup();
    await openConversation(harness);
    await sendAndConnect(harness);

    harness.store.getState().stop();

    // Ni bulle vide ni « non envoyé » en attendant la relecture.
    expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'complete']);
    await waitFor(() => {
      expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(2);
    });
    await waitFor(() => {
      expect(shown(harness.store)).toEqual([
        ['user', 'Une recette de crêpes ?', 'complete'],
        ['assistant', 'Voici…', 'complete'],
      ]);
    });
  });

  it('stop sans réponse en cours ne fait rien', async () => {
    const harness = setup();
    await openConversation(harness);

    harness.store.getState().stop();

    expect(harness.store.getState().replying).toBe(false);
  });

  it('erreur du flux après du texte : garde le texte, marqué interrompu, et affiche le message', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('Bien '), {
      type: 'error',
      code: 'interrupted',
      message: 'La réponse a été interrompue.',
    });

    await waitFor(() => {
      expect(harness.store.getState().error).toBe('La réponse a été interrompue.');
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Bien ', 'interrupted']);
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.timers.pending()).toBe(0);
  });

  it('erreur « internal » après du texte : la réponse est en échec, avec son texte partiel', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('Bien '), {
      type: 'error',
      code: 'internal',
      message: 'Erreur interne du serveur.',
    });

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Bien ', 'error']);
    expect(harness.store.getState().errorCode).toBe('internal');
  });

  it('garde le code de l’erreur du flux, et l’oublie à l’envoi suivant ou sur un autre échec', async () => {
    let readsFail = false;
    const harness = setup((request) =>
      readsFail && request.method === 'GET' ? offline() : undefined,
    );
    await openConversation(harness);
    expect(harness.store.getState().errorCode).toBeNull();
    const stream = await sendAndConnect(harness);
    stream.push(start, {
      type: 'error',
      code: 'llm_timeout',
      message: 'Murphy ne répond pas. Réessaie.',
    });
    await waitFor(() => {
      expect(harness.store.getState().errorCode).toBe('llm_timeout');
    });

    await sendAndConnect(harness, 'Encore ?');
    expect(harness.store.getState().errorCode).toBeNull();
    harness.streams[1]?.push(start, {
      type: 'error',
      code: 'llm_error',
      message: 'Murphy a rencontré un problème. Réessaie.',
    });
    await waitFor(() => {
      expect(harness.store.getState().errorCode).toBe('llm_error');
    });

    readsFail = true;
    await harness.store.getState().reload();
    expect(harness.store.getState().error).toBe(OFFLINE_TEXT);
    expect(harness.store.getState().errorCode).toBeNull();
  });

  it('erreur du flux avant tout texte : la réponse est en échec', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, {
      type: 'error',
      code: 'llm_error',
      message: 'Murphy a rencontré un problème. Réessaie.',
    });

    await waitFor(() => {
      expect(harness.store.getState().error).toBe('Murphy a rencontré un problème. Réessaie.');
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'error']);
    expect(harness.store.getState().errorCode).toBe('llm_error');
  });

  it('coupure avant « done » : garde le texte reçu et relit les messages', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('Bien '));
    stream.close();

    await waitFor(() => {
      expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(2);
    });
    expect(harness.store.getState().replying).toBe(false);
  });

  it('coupure après « done » : ce n’est pas une erreur, rien n’est relu', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('Oui.'), done);
    stream.close();

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(harness.store.getState().error).toBeNull();
    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(1);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Oui.', 'complete']);
  });

  it('échec avant le flux : garde le message « non envoyé », retire la réponse vide et affiche l’erreur', async () => {
    const harness = setup((request) =>
      request.method === 'POST'
        ? Promise.reject(new TypeError('Network request failed'))
        : undefined,
    );
    await openConversation(harness);

    harness.store.getState().send('Et des gaufres ?');

    await waitFor(() => {
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    });
    expect(harness.store.getState().error).toBe(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
    expect(harness.store.getState().keys).toHaveLength(history.length + 1);
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.onFailure).toHaveBeenCalledWith({ kind: 'offline' }, CONVERSATION_ID);
  });

  it.each([
    [401, 'unauthorized', "Code d'accès incorrect.", 'unauthorized'],
    [404, 'not_found', 'Conversation introuvable.', 'not_found'],
  ] as const)(
    'échec %i avant le flux : signale « %s » avec la conversation',
    async (status, code, text, kind) => {
      const harness = setup((request) =>
        request.method === 'POST' ? envelope(status, code, text) : undefined,
      );
      await openConversation(harness);

      harness.store.getState().send('Et des gaufres ?');

      await waitFor(() => {
        expect(harness.onFailure).toHaveBeenCalledWith({ kind }, CONVERSATION_ID);
      });
      expect(harness.store.getState().error).toBe(text);
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    },
  );
});

describe('changement de conversation', () => {
  it('arrête la réponse en cours et ignore ses événements suivants', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(stream.aborted()).toBe(true);
    // Le stop avant « start » ne relit pas la nouvelle conversation une deuxième fois.
    expect(countRequests(harness, 'GET', `/conversations/${OTHER_CONVERSATION_ID}/messages`)).toBe(
      1,
    );
    stream.push(start, delta('Trop tard'), done, { type: 'title', title: 'Ailleurs' });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    const state = harness.store.getState();
    expect(state.conversationId).toBe(OTHER_CONVERSATION_ID);
    expect(state.keys).toEqual([]);
    expect(state.replying).toBe(false);
    expect(harness.onTitle).not.toHaveBeenCalled();
  });

  it('rouvrir la même conversation pendant une réponse ne l’interrompt pas', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));
    await waitFor(() => {
      expect(harness.store.getState().messages[keyOfLast(harness.store)]?.id).toBe(ASSISTANT_ID);
    });

    await openConversation(harness);

    expect(stream.aborted()).toBe(false);
    expect(harness.store.getState().replying).toBe(true);
    expect(harness.store.getState().keys).toHaveLength(history.length + 2);
    stream.push(delta('sûr !'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Bien sûr !', 'complete']);
  });

  it('rouvrir une conversation qui n’a pas pu se charger repart de zéro : l’ancienne erreur disparaît', async () => {
    let offline = true;
    const harness = setup(() =>
      offline ? Promise.reject(new TypeError('Network request failed')) : undefined,
    );
    await openConversation(harness);
    expect(harness.store.getState().error).not.toBeNull();
    offline = false;

    const reopen = harness.store.getState().open(CONVERSATION_ID);

    expect(harness.store.getState().error).toBeNull();
    await reopen;
    expect(harness.store.getState().loaded).toBe(true);
  });

  it('rouvrir la même conversation hors réponse relit ses messages sans les vider', async () => {
    let answerReload: (response: Response) => void = () => undefined;
    let reads = 0;
    const harness = setup((request) => {
      if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
      reads += 1;
      if (reads === 1) return json({ messages: history });
      return new Promise<Response>((resolve) => {
        answerReload = resolve;
      });
    });
    await openConversation(harness);

    const reopen = harness.store.getState().open(CONVERSATION_ID);

    // Rien ne clignote : les messages restent affichés pendant la relecture.
    expect(harness.store.getState().keys).toEqual(history.map((m) => m.id));
    expect(harness.store.getState().loaded).toBe(true);
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    answerReload(json({ messages: [...history, message('user', 'Ajouté ailleurs')] }));
    await reopen;
    expect(harness.store.getState().keys).toHaveLength(history.length + 1);
  });

  it('n’oublie aucune minuterie quand on quitte une réponse en cours d’écriture', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(2);
    });

    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(harness.timers.pending()).toBe(0);
  });

  it('n’affiche pas l’échec de lecture d’une conversation quittée entre-temps', async () => {
    let failFirst: (error: Error) => void = () => undefined;
    const harness = setup((request) =>
      request.path === MESSAGES_PATH
        ? new Promise<Response>((_resolve, reject) => {
            failFirst = reject;
          })
        : undefined,
    );
    const first = harness.store.getState().open(CONVERSATION_ID);
    await waitFor(() => {
      expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(1);
    });

    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    failFirst(new TypeError('Network request failed'));
    await first;

    expect(harness.store.getState().error).toBeNull();
    expect(harness.store.getState().loaded).toBe(true);
    expect(harness.onFailure).not.toHaveBeenCalled();
  });

  it('transmet chaque titre avec sa conversation, même quittée entre-temps', async () => {
    const harness = setup();
    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Oui.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });

    await openConversation(harness);
    stream.push({ type: 'title', title: 'Ailleurs' });

    await waitFor(() => {
      expect(harness.onTitle).toHaveBeenCalledWith(OTHER_CONVERSATION_ID, 'Ailleurs');
    });
  });

  it('le titre d’une conversation quittée ne touche pas à la conversation ouverte', async () => {
    const harness = setup();
    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Oui.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });

    await openConversation(harness);
    stream.push({ type: 'title', title: 'Ailleurs' });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(harness.store.getState().conversationId).toBe(CONVERSATION_ID);
    expect(shown(harness.store)).toEqual([
      ['user', 'Une recette de crêpes ?', 'complete'],
      ['assistant', 'Voici…', 'complete'],
    ]);
    expect(harness.store.getState().replying).toBe(false);
  });

  it('ignore une relecture qui revient après l’ouverture d’une autre conversation', async () => {
    let answerReload: (response: Response) => void = () => undefined;
    let reads = 0;
    const harness = setup((request) => {
      if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
      reads += 1;
      if (reads === 1) return json({ messages: history });
      return new Promise<Response>((resolve) => {
        answerReload = resolve;
      });
    });
    await openConversation(harness);
    const reload = harness.store.getState().reload();
    await waitFor(() => {
      expect(reads).toBe(2);
    });

    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    answerReload(json({ messages: history }));
    await reload;

    expect(harness.store.getState().keys).toEqual([]);
  });

  it('ne relit pas par-dessus une réponse qui a commencé entre-temps', async () => {
    let answerReload: (response: Response) => void = () => undefined;
    let reads = 0;
    const harness = setup((request) => {
      if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
      reads += 1;
      if (reads === 1) return json({ messages: history });
      return new Promise<Response>((resolve) => {
        answerReload = resolve;
      });
    });
    await openConversation(harness);
    const reload = harness.store.getState().reload();
    await waitFor(() => {
      expect(reads).toBe(2);
    });

    await sendAndConnect(harness);
    answerReload(json({ messages: [] }));
    await reload;

    expect(harness.store.getState().keys).toHaveLength(history.length + 2);
  });

  it('une relecture tardive après une coupure n’efface pas l’échange suivant', async () => {
    let releaseReload: () => void = () => undefined;
    let reads = 0;
    const harness = setup((request) => {
      if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
      reads += 1;
      if (reads === 1) return json({ messages: history });
      // La relecture lancée par la coupure reste en attente : sa réponse date d'avant le second envoi.
      return new Promise<Response>((resolve) => {
        releaseReload = () => {
          resolve(json({ messages: history }));
        };
      });
    });
    await openConversation(harness);
    const cut = await sendAndConnect(harness, 'Premier');
    cut.push(start, delta('Un'));
    cut.close();
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    expect(harness.store.getState().replying).toBe(false);

    const second = await sendAndConnect(harness, 'Second');
    second.push(start, delta('Deux.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    releaseReload();
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(shown(harness.store).slice(-2)).toEqual([
      ['user', 'Second', 'complete'],
      ['assistant', 'Deux.', 'complete'],
    ]);
    expect(harness.store.getState().error).toBeNull();
  });

  it.each([
    [
      'un stop avant « start »',
      (_stream: FakeStream, harness: Harness) => {
        harness.store.getState().stop();
      },
    ],
    [
      'une coupure',
      (stream: FakeStream) => {
        stream.push(start, delta('Un'));
        stream.close();
      },
    ],
  ])(
    'une relecture abandonnée après %s par un nouvel envoi est refaite après le « done » suivant',
    async (_case, end) => {
      const reads = laterReads();
      const harness = setup(reads.handler);
      await openConversation(harness);
      const first = await sendAndConnect(harness, 'Premier');
      end(first, harness);
      await waitFor(() => {
        expect(reads.reads()).toBe(2);
      });

      const second = await sendAndConnect(harness, 'Second');
      reads.answer(json({ messages: history }));
      await tick();
      expect(reads.reads()).toBe(2);
      second.push(start, delta('Deux.'), done);

      await waitFor(() => {
        expect(reads.reads()).toBe(3);
      });
      const server = [
        ...history,
        message('user', 'Premier'),
        message('assistant', 'Un', 'interrupted'),
        message('user', 'Second'),
        message('assistant', 'Deux.'),
      ];
      reads.answer(json({ messages: server }));
      await waitFor(() => {
        expect(harness.store.getState().keys).toEqual(server.map((m) => m.id));
      });
    },
  );

  it('une relecture abandonnée est refaite aussi quand l’échange suivant finit en erreur', async () => {
    const reads = laterReads();
    const harness = setup(reads.handler);
    await openConversation(harness);
    await sendAndConnect(harness, 'Premier');
    harness.store.getState().stop();
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
    const second = await sendAndConnect(harness, 'Second');
    reads.answer(json({ messages: history }));
    await tick();

    second.push(start, {
      type: 'error',
      code: 'llm_error',
      message: 'Murphy a rencontré un problème. Réessaie.',
    });

    await waitFor(() => {
      expect(reads.reads()).toBe(3);
    });
  });

  it.each([
    ['abandonnée par l’ouverture d’une autre conversation', false],
    ['abandonnée par un envoi, puis la conversation quittée', true],
  ])(
    'une relecture %s n’est pas refaite dans la nouvelle conversation',
    async (_case, sendFirst) => {
      const reads = laterReads();
      const harness = setup(reads.handler);
      await openConversation(harness);
      const cut = await sendAndConnect(harness, 'Premier');
      cut.push(start, delta('Un'));
      cut.close();
      await waitFor(() => {
        expect(reads.reads()).toBe(2);
      });
      if (sendFirst) {
        // La relecture revient après l'envoi : elle est à refaire, puis la conversation est quittée.
        await sendAndConnect(harness, 'Second');
        reads.answer(json({ messages: history }));
        await tick();
        await harness.store.getState().open(OTHER_CONVERSATION_ID);
      } else {
        await harness.store.getState().open(OTHER_CONVERSATION_ID);
        reads.answer(json({ messages: history }));
        await tick();
      }
      const other = await sendAndConnect(harness, 'Ailleurs');
      other.push(start, delta('Oui.'), done);
      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });
      await tick();

      const otherPath = `/conversations/${OTHER_CONVERSATION_ID}/messages`;
      expect(countRequests(harness, 'GET', otherPath)).toBe(1);
    },
  );

  it('l’échec d’une relecture tardive n’affiche pas d’erreur après l’échange suivant', async () => {
    let releaseReload: () => void = () => undefined;
    let reads = 0;
    const harness = setup((request) => {
      if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
      reads += 1;
      if (reads === 1) return json({ messages: history });
      return new Promise<Response>((_resolve, reject) => {
        releaseReload = () => {
          reject(new TypeError('Network request failed'));
        };
      });
    });
    await openConversation(harness);
    const cut = await sendAndConnect(harness, 'Premier');
    cut.push(start, delta('Un'));
    cut.close();
    await waitFor(() => {
      expect(reads).toBe(2);
    });

    const second = await sendAndConnect(harness, 'Second');
    second.push(start, delta('Deux.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    releaseReload();
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    expect(harness.store.getState().error).toBeNull();
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Deux.', 'complete']);
  });

  it('une relecture qui échoue garde les messages affichés et montre l’erreur', async () => {
    let reads = 0;
    const harness = setup((request) => {
      if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
      reads += 1;
      return reads === 1 ? json({ messages: history }) : hang(request);
    });
    harness.timers.advance(0);
    await openConversation(harness);

    const reload = harness.store.getState().reload();
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    harness.timers.advance(15_000);
    await reload;

    expect(harness.store.getState().keys).toEqual(history.map((m) => m.id));
    expect(harness.store.getState().error).toBe(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
  });
});

/** Lets the pending promises and stream reads run. */
async function tick(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

/** A read of the messages answered by hand, from the second one on (the first gives `first`). */
function laterReads(first: Message[] = history): {
  handler: (request: Request) => Promise<Response> | Response | undefined;
  reads: () => number;
  /** Answers the oldest pending read, or the newest with `'last'`. */
  answer: (response: Response | Error, which?: 'first' | 'last') => void;
} {
  let reads = 0;
  const pending: ((response: Response | Error) => void)[] = [];
  return {
    handler: (request) => {
      if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
      reads += 1;
      if (reads === 1) return json({ messages: first });
      return new Promise<Response>((resolve, reject) => {
        pending.push((answer) => {
          if (answer instanceof Error) reject(answer);
          else resolve(answer);
        });
      });
    },
    reads: () => reads,
    answer: (response, which = 'first') => {
      const next = which === 'first' ? pending.shift() : pending.pop();
      if (next === undefined) throw new Error('Aucune relecture en attente');
      next(response);
    },
  };
}

const offline = () => Promise.reject(new TypeError('Network request failed'));
const OFFLINE_TEXT = 'Murphy fait dodo : impossible de joindre le serveur.';

describe('message non envoyé', () => {
  it('erreur du serveur avant « start » : « non envoyé » tout de suite, sans relire', async () => {
    const harness = setup((request) =>
      request.method === 'POST'
        ? envelope(500, 'internal', 'Erreur interne du serveur.')
        : undefined,
    );
    await openConversation(harness);

    harness.store.getState().send('Et des gaufres ?');

    await waitFor(() => {
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    });
    expect(harness.store.getState().error).toBe('Erreur interne du serveur.');
    await tick();
    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(1);
  });

  it('hors ligne avant « start » : relit les messages avant de proposer « non envoyé »', async () => {
    const reads = laterReads();
    const harness = setup((request) =>
      request.method === 'POST' ? offline() : reads.handler(request),
    );
    await openConversation(harness);

    harness.store.getState().send('Et des gaufres ?');

    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
    // Tant que la relecture n'a pas répondu, rien ne propose de renvoyer le message.
    expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'complete']);
    expect(harness.store.getState().replying).toBe(false);

    reads.answer(json({ messages: history }));

    await waitFor(() => {
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    });
    expect(shown(harness.store)).toHaveLength(history.length + 1);
    expect(harness.store.getState().error).toBe(OFFLINE_TEXT);
  });

  it('hors ligne, mais le serveur avait enregistré le message : ni « non envoyé » ni doublon', async () => {
    const saved = [
      ...history,
      message('user', 'Et des gaufres ?'),
      message('assistant', '', 'interrupted'),
    ];
    const reads = laterReads();
    const harness = setup((request) =>
      request.method === 'POST' ? offline() : reads.handler(request),
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });

    reads.answer(json({ messages: saved }));

    await waitFor(() => {
      expect(harness.store.getState().keys).toEqual(saved.map((m) => m.id));
    });
    expect(shown(harness.store).map(([, , status]) => status)).not.toContain('unsent');
    expect(harness.store.getState().error).toBeNull();
  });

  it('un message identique déjà là avant l’envoi ne prouve pas que le nouveau est arrivé', async () => {
    const same = [...history, message('user', 'Et des gaufres ?'), message('assistant', 'Oui.')];
    const reads = laterReads(same);
    const harness = setup((request) =>
      request.method === 'POST' ? offline() : reads.handler(request),
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });

    reads.answer(json({ messages: same }));

    await waitFor(() => {
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    });
  });

  it('un autre message nouveau du serveur ne prouve pas que celui-ci est arrivé', async () => {
    const reads = laterReads();
    const harness = setup((request) =>
      request.method === 'POST' ? offline() : reads.handler(request),
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });

    reads.answer(json({ messages: [...history, message('user', 'Autre chose')] }));

    await waitFor(() => {
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    });
  });

  it('une réponse de Murphy qui a le même texte ne prouve pas que le message est arrivé', async () => {
    const reads = laterReads();
    const harness = setup((request) =>
      request.method === 'POST' ? offline() : reads.handler(request),
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });

    reads.answer(json({ messages: [...history, message('assistant', 'Et des gaufres ?')] }));

    await waitFor(() => {
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    });
  });

  it.each([
    ['absent du serveur', false],
    ['enregistré par le serveur', true],
  ])(
    'une relecture qui arrive pendant la vérification garde le message, puis le règle (%s)',
    async (_case, savedOnServer) => {
      const saved = [
        ...history,
        message('user', 'Et des gaufres ?'),
        message('assistant', '', 'interrupted'),
      ];
      const fresh = savedOnServer ? saved : history;
      const reads = laterReads();
      const harness = setup((request) =>
        request.method === 'POST' ? offline() : reads.handler(request),
      );
      await openConversation(harness);
      harness.store.getState().send('Et des gaufres ?');
      await waitFor(() => {
        expect(reads.reads()).toBe(2);
      });

      // Retour des Réglages pendant la vérification : la conversation est relue.
      const reopen = harness.store.getState().open(CONVERSATION_ID);
      await waitFor(() => {
        expect(reads.reads()).toBe(3);
      });
      reads.answer(json({ messages: fresh }), 'last');
      await reopen;

      const expected = savedOnServer
        ? saved.map((m): [string, string, string] => [m.role, m.content, m.status])
        : [
            ...history.map((m): [string, string, string] => [m.role, m.content, m.status]),
            ['user', 'Et des gaufres ?', 'unsent'],
          ];
      expect(shown(harness.store)).toEqual(expected);

      // La vérification, demandée avant, répond après, et autrement : sa réponse est ignorée.
      reads.answer(json({ messages: savedOnServer ? history : saved }));
      await tick();
      expect(shown(harness.store)).toEqual(expected);
    },
  );

  it('les messages non envoyés disparaissent quand une autre conversation s’ouvre', async () => {
    const harness = setup((request) =>
      request.method === 'POST'
        ? envelope(500, 'internal', 'Erreur interne du serveur.')
        : undefined,
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(shown(harness.store).at(-1)?.[2]).toBe('unsent');
    });

    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(harness.store.getState().keys).toEqual([]);
  });

  it('hors ligne, et la relecture échoue aussi : « non envoyé »', async () => {
    const reads = laterReads();
    const harness = setup((request) =>
      request.method === 'POST' ? offline() : reads.handler(request),
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });

    reads.answer(new TypeError('Network request failed'));

    await waitFor(() => {
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    });
    expect(harness.store.getState().error).toBe(OFFLINE_TEXT);
  });

  it('un envoi pendant la relecture : la relecture est ignorée, le premier message reste « non envoyé »', async () => {
    let posts = 0;
    const reads = laterReads();
    const harness = setup((request) => {
      if (request.method !== 'POST') return reads.handler(request);
      posts += 1;
      return posts === 1 ? offline() : undefined;
    });
    await openConversation(harness);
    harness.store.getState().send('Premier');
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });

    await sendAndConnect(harness, 'Second');
    reads.answer(json({ messages: history }));
    await tick();

    expect(shown(harness.store).slice(history.length)).toEqual([
      ['user', 'Premier', 'unsent'],
      ['user', 'Second', 'complete'],
      ['assistant', '', 'streaming'],
    ]);
  });

  it('reste affiché, à la fin, après une relecture des messages', async () => {
    const harness = setup((request) =>
      request.method === 'POST'
        ? envelope(500, 'internal', 'Erreur interne du serveur.')
        : undefined,
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(shown(harness.store).at(-1)?.[2]).toBe('unsent');
    });

    await harness.store.getState().reload();

    expect(shown(harness.store)).toEqual([
      ['user', 'Une recette de crêpes ?', 'complete'],
      ['assistant', 'Voici…', 'complete'],
      ['user', 'Et des gaufres ?', 'unsent'],
    ]);
  });

  it('« Réessayer » renvoie le même texte, puis la réponse arrive dans la nouvelle bulle', async () => {
    let posts = 0;
    const harness = setup((request) => {
      if (request.method !== 'POST') return undefined;
      posts += 1;
      return posts === 1 ? envelope(500, 'internal', 'Erreur interne du serveur.') : undefined;
    });
    await openConversation(harness);
    harness.store.getState().send('  Et des gaufres ?  ');
    await waitFor(() => {
      expect(shown(harness.store).at(-1)?.[2]).toBe('unsent');
    });

    expect(harness.store.getState().resend(keyOfLast(harness.store))).toBe(true);

    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });
    const bodies = harness.requests.filter((r) => r.method === 'POST').map((r) => r.body);
    expect(bodies).toEqual([{ content: 'Et des gaufres ?' }, { content: 'Et des gaufres ?' }]);
    expect(harness.store.getState().error).toBeNull();
    expect(shown(harness.store).slice(history.length)).toEqual([
      ['user', 'Et des gaufres ?', 'complete'],
      ['assistant', '', 'streaming'],
    ]);
    harness.streams[0]?.push(start, delta('Oui.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    const { keys, messages } = harness.store.getState();
    expect(keys.slice(-2).map((key) => messages[key]?.id)).toEqual([USER_ID, ASSISTANT_ID]);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Oui.', 'complete']);
  });

  it('« Réessayer » ne vaut que pour un message non envoyé, et pas pendant une réponse', async () => {
    let posts = 0;
    const harness = setup((request) => {
      if (request.method !== 'POST') return undefined;
      posts += 1;
      return posts === 1 ? envelope(500, 'internal', 'Erreur interne du serveur.') : undefined;
    });
    await openConversation(harness);
    expect(harness.store.getState().resend(history[0]?.id ?? '')).toBe(false);
    expect(harness.store.getState().resend('inconnue')).toBe(false);
    harness.store.getState().send('Premier');
    await waitFor(() => {
      expect(shown(harness.store).at(-1)?.[2]).toBe('unsent');
    });
    const unsentKey = keyOfLast(harness.store);
    await sendAndConnect(harness, 'Second');

    expect(harness.store.getState().resend(unsentKey)).toBe(false);

    expect(harness.store.getState().messages[unsentKey]?.status).toBe('unsent');
    expect(posts).toBe(2);
  });
});

describe('événements appliqués à la bonne bulle', () => {
  it('des deltas faits d’espaces ne s’affichent pas, et une erreur ensuite laisse la réponse vide', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('  '), delta('\n'));
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(2);
    });
    harness.timers.advance(DELTA_FLUSH_MS);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'streaming']);

    stream.push({
      type: 'error',
      code: 'llm_error',
      message: 'Murphy a rencontré un problème. Réessaie.',
    });
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'error']);
  });
});

const failedHistory = [
  message('user', 'Une recette de crêpes ?'),
  message('assistant', 'Ancien texte', 'interrupted'),
];
const RETRY_PATH = `${MESSAGES_PATH}/retry`;

/** A store on a conversation whose last reply was interrupted; reads go through `reads`. */
function setupRetry(
  reads = laterReads(failedHistory),
  handler?: (request: Request) => Response | Promise<Response> | undefined,
): Harness {
  return setup((request) => handler?.(request) ?? reads.handler(request));
}

async function retryAndConnect(harness: Harness): Promise<FakeStream> {
  const count = harness.streams.length;
  expect(harness.store.getState().retry()).toBe(true);
  await waitFor(() => {
    expect(harness.streams).toHaveLength(count + 1);
  });
  const stream = harness.streams[count];
  if (stream === undefined) throw new Error('Flux absent');
  return stream;
}

const llmError = {
  type: 'error',
  code: 'llm_error',
  message: 'Murphy a rencontré un problème. Réessaie.',
} as const;

describe('reprise de la dernière réponse', () => {
  it('garde l’ancien texte à « start », et ne le remplace qu’au premier delta visible', async () => {
    const harness = setupRetry();
    await openConversation(harness);

    const stream = await retryAndConnect(harness);

    const post = harness.requests.find((r) => r.method === 'POST');
    expect(post).toMatchObject({ path: RETRY_PATH, body: undefined });
    expect(harness.store.getState().replying).toBe(true);
    expect(shown(harness.store)).toHaveLength(failedHistory.length);
    // « retrying » : l'ancien texte reste, en attendant le premier mot de la nouvelle réponse.
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'retrying']);
    stream.push(start, delta(' '), delta('\n'));
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(2);
    });
    harness.timers.advance(DELTA_FLUSH_MS);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'retrying']);

    stream.push(delta('Nouveau'));
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(2);
    });
    harness.timers.advance(DELTA_FLUSH_MS);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', ' \nNouveau', 'streaming']);

    stream.push(done, { type: 'title', title: 'Crêpes' });
    stream.close();
    await waitFor(() => {
      expect(harness.onTitle).toHaveBeenCalledWith(CONVERSATION_ID, 'Crêpes');
    });
    expect(shown(harness.store)).toEqual([
      ['user', 'Une recette de crêpes ?', 'complete'],
      ['assistant', ' \nNouveau', 'complete'],
    ]);
    expect(harness.store.getState().replying).toBe(false);
  });

  it('erreur avant tout texte visible : l’ancien texte et son statut restent, puis l’appli relit', async () => {
    const reads = laterReads(failedHistory);
    const harness = setupRetry(reads);
    await openConversation(harness);
    const stream = await retryAndConnect(harness);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'retrying']);

    stream.push(start, delta('  '), llmError);

    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
    expect(harness.store.getState().error).toBe('Murphy a rencontré un problème. Réessaie.');
    expect(harness.store.getState().replying).toBe(false);
    reads.answer(json({ messages: failedHistory }));
    await tick();
    expect(harness.timers.pending()).toBe(0);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
    // La relecture n'efface ni le message ni le code de l'erreur de la reprise.
    expect(harness.store.getState().error).toBe('Murphy a rencontré un problème. Réessaie.');
    expect(harness.store.getState().errorCode).toBe('llm_error');
  });

  it('coupure avant tout texte visible : l’ancien texte reste, puis l’appli relit', async () => {
    const reads = laterReads(failedHistory);
    const harness = setupRetry(reads);
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    stream.push(start);
    stream.close();

    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
    expect(harness.store.getState().replying).toBe(false);
  });

  it('stop avant tout texte visible : l’ancien texte et son statut restent', async () => {
    const harness = setupRetry();
    await openConversation(harness);
    const stream = await retryAndConnect(harness);
    stream.push(start, delta(' '));
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(2);
    });

    harness.store.getState().stop();

    expect(stream.aborted()).toBe(true);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.timers.pending()).toBe(0);
  });

  it('stop avant « start » : l’ancien texte reste, et l’appli relit les messages', async () => {
    const reads = laterReads(failedHistory);
    const harness = setupRetry(reads);
    await openConversation(harness);
    await retryAndConnect(harness);

    harness.store.getState().stop();

    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
  });

  it('erreur après du nouveau texte : le nouveau texte partiel remplace l’ancien', async () => {
    const harness = setupRetry();
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    stream.push(start, delta('Nouv'), {
      type: 'error',
      code: 'interrupted',
      message: 'La réponse a été interrompue.',
    });

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Nouv', 'interrupted']);
  });

  it('erreur « internal » après du nouveau texte : le nouveau texte reste, en échec', async () => {
    const harness = setupRetry();
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    stream.push(start, delta('Nouv'), {
      type: 'error',
      code: 'internal',
      message: 'Erreur interne du serveur.',
    });

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Nouv', 'error']);
  });

  it('coupure après du nouveau texte : le nouveau texte reste, interrompu', async () => {
    const harness = setupRetry();
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    stream.push(start, delta('Nouv'));
    stream.close();

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Nouv', 'interrupted']);
  });

  it('refus du serveur avant le flux : l’ancien statut revient et l’erreur s’affiche', async () => {
    const harness = setupRetry(undefined, (request) =>
      request.method === 'POST' ? envelope(409, 'conflict', 'Rien à réessayer.') : undefined,
    );
    await openConversation(harness);

    expect(harness.store.getState().retry()).toBe(true);

    await waitFor(() => {
      expect(harness.store.getState().error).toBe('Rien à réessayer.');
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.onFailure).toHaveBeenCalledWith(
      { kind: 'server', status: 409, code: 'conflict', message: 'Rien à réessayer.' },
      CONVERSATION_ID,
    );
  });

  it.each([
    [401, 'unauthorized', "Code d'accès incorrect."],
    [404, 'not_found', 'Conversation introuvable.'],
  ] as const)(
    'refus %i avant le flux : signale « %s » avec la conversation',
    async (status, kind, text) => {
      const harness = setupRetry(undefined, (request) =>
        request.method === 'POST' ? envelope(status, kind, text) : undefined,
      );
      await openConversation(harness);

      expect(harness.store.getState().retry()).toBe(true);

      await waitFor(() => {
        expect(harness.onFailure).toHaveBeenCalledWith({ kind }, CONVERSATION_ID);
      });
      expect(harness.store.getState().error).toBe(text);
    },
  );

  it.each([
    [
      'stop',
      (_stream: FakeStream, harness: Harness) => {
        harness.store.getState().stop();
      },
    ],
    [
      'coupure',
      (stream: FakeStream) => {
        stream.close();
      },
    ],
  ])(
    '%s après du nouveau texte, sur une réponse en échec : le nouveau texte est interrompu',
    async (_case, end) => {
      const harness = setupRetry(
        laterReads([message('user', 'Une question'), message('assistant', '', 'error')]),
      );
      await openConversation(harness);
      const stream = await retryAndConnect(harness);
      stream.push(start, delta('Nouv'));
      await waitFor(() => {
        expect(harness.timers.pending()).toBe(2);
      });
      harness.timers.advance(DELTA_FLUSH_MS);

      end(stream, harness);

      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });
      expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Nouv', 'interrupted']);
    },
  );

  it('reprend une réponse en échec et vide, puis termine la nouvelle', async () => {
    const harness = setupRetry(
      laterReads([message('user', 'Une question'), message('assistant', '', 'error')]),
    );
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    stream.push(start, delta('Voilà.'), done);

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Voilà.', 'complete']);
  });

  it('ignore un message non envoyé placé après la dernière réponse', async () => {
    const harness = setupRetry(undefined, (request) =>
      request.method === 'POST' && request.path === MESSAGES_PATH
        ? envelope(500, 'internal', 'Erreur interne du serveur.')
        : undefined,
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(shown(harness.store).at(-1)?.[2]).toBe('unsent');
    });

    const stream = await retryAndConnect(harness);
    stream.push(start, delta('Nouveau'), done);

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store)).toEqual([
      ['user', 'Une recette de crêpes ?', 'complete'],
      ['assistant', 'Nouveau', 'complete'],
      ['user', 'Et des gaufres ?', 'unsent'],
    ]);
  });

  it.each([
    ['la dernière réponse est complète', history],
    ['la conversation est vide', []],
    ['le dernier message est celui de l’utilisateur', [message('user', 'Seul')]],
  ])('refuse une reprise quand %s', async (_case, messages) => {
    const harness = setupRetry(laterReads(messages));
    await openConversation(harness);

    expect(harness.store.getState().retry()).toBe(false);

    expect(harness.store.getState().replying).toBe(false);
    expect(harness.requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('refuse une reprise sans conversation chargée, ou pendant une réponse', async () => {
    const empty = setup();
    expect(empty.store.getState().retry()).toBe(false);

    const harness = setupRetry();
    await openConversation(harness);
    await retryAndConnect(harness);

    expect(harness.store.getState().retry()).toBe(false);
    expect(harness.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('une relecture lancée avant la reprise est ignorée', async () => {
    const reads = laterReads(failedHistory);
    const harness = setupRetry(reads);
    await openConversation(harness);
    const reload = harness.store.getState().reload();
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });

    await retryAndConnect(harness);
    reads.answer(json({ messages: [] }));
    await reload;

    expect(shown(harness.store)).toEqual([
      ['user', 'Une recette de crêpes ?', 'complete'],
      ['assistant', 'Ancien texte', 'retrying'],
    ]);
  });

  it('une réponse en échec et vide : « retrying », puis « error » de nouveau sur une erreur précoce', async () => {
    const harness = setupRetry(
      laterReads([message('user', 'Une question'), message('assistant', '', 'error')]),
    );
    await openConversation(harness);
    const stream = await retryAndConnect(harness);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'retrying']);

    stream.push(start, llmError);

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'error']);
  });

  it('refuse une reprise pendant une réponse, même sur une réponse en échec', async () => {
    const harness = setupRetry(
      laterReads([message('user', 'Une question'), message('assistant', '', 'error')]),
    );
    await openConversation(harness);
    harness.store.setState({ replying: true });

    expect(harness.store.getState().retry()).toBe(false);

    expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'error']);
    expect(harness.requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it.each(['Rien à réessayer.', 'Une réponse est déjà en cours.'])(
    'refus 409 « %s » : l’appli relit les messages, et l’erreur reste affichée',
    async (text) => {
      const reads = laterReads(failedHistory);
      const harness = setupRetry(reads, (request) =>
        request.method === 'POST' ? envelope(409, 'conflict', text) : undefined,
      );
      await openConversation(harness);

      expect(harness.store.getState().retry()).toBe(true);

      await waitFor(() => {
        expect(reads.reads()).toBe(2);
      });
      // Une reprise faite ailleurs a terminé la réponse.
      reads.answer(
        json({
          messages: [
            message('user', 'Une recette de crêpes ?'),
            message('assistant', 'Texte complet', 'complete'),
          ],
        }),
      );
      await waitFor(() => {
        expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Texte complet', 'complete']);
      });
      expect(harness.store.getState().error).toBe(text);
      expect(harness.store.getState().errorKind).toBe('server');
      expect(harness.store.getState().replying).toBe(false);
    },
  );

  it('un autre refus avant le flux ne relit pas les messages', async () => {
    const reads = laterReads(failedHistory);
    const harness = setupRetry(reads, (request) =>
      request.method === 'POST' ? envelope(400, 'invalid_request', 'Requête invalide.') : undefined,
    );
    await openConversation(harness);

    expect(harness.store.getState().retry()).toBe(true);

    await waitFor(() => {
      expect(harness.store.getState().error).toBe('Requête invalide.');
    });
    await tick();
    expect(reads.reads()).toBe(1);
  });
});

function keyOfLast(store: MessageStore): string {
  const key = store.getState().keys.at(-1);
  if (key === undefined) throw new Error('Aucun message');
  return key;
}

describe('type de l’échec affiché', () => {
  it('suit chaque lecture : « offline », « server », puis rien après une lecture réussie', async () => {
    let mode: 'ok' | 'offline' | 'server' = 'offline';
    const harness = setup((request) => {
      if (request.method !== 'GET' || mode === 'ok') return undefined;
      return mode === 'offline'
        ? offline()
        : envelope(500, 'internal', 'Erreur interne du serveur.');
    });
    expect(harness.store.getState().errorKind).toBeNull();

    await openConversation(harness);
    expect(harness.store.getState().errorKind).toBe('offline');
    mode = 'server';
    await harness.store.getState().reload();
    expect(harness.store.getState().errorKind).toBe('server');
    mode = 'ok';
    await harness.store.getState().reload();

    expect(harness.store.getState().error).toBeNull();
    expect(harness.store.getState().errorKind).toBeNull();
  });

  it('s’efface à l’envoi, et reste vide pour une erreur du flux', async () => {
    let readsFail = false;
    const harness = setup((request) =>
      readsFail && request.method === 'GET' ? offline() : undefined,
    );
    await openConversation(harness);
    readsFail = true;
    await harness.store.getState().reload();
    expect(harness.store.getState().errorKind).toBe('offline');

    const stream = await sendAndConnect(harness);
    expect(harness.store.getState().errorKind).toBeNull();
    stream.push(start, {
      type: 'error',
      code: 'llm_error',
      message: 'Murphy a rencontré un problème. Réessaie.',
    });

    await waitFor(() => {
      expect(harness.store.getState().errorCode).toBe('llm_error');
    });
    expect(harness.store.getState().errorKind).toBeNull();
  });

  it('« offline » pour un message non envoyé faute de réseau', async () => {
    const reads = laterReads();
    const harness = setup((request) =>
      request.method === 'POST' ? offline() : reads.handler(request),
    );
    await openConversation(harness);
    harness.store.getState().send('Et des gaufres ?');
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });

    reads.answer(json({ messages: history }));

    await waitFor(() => {
      expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'unsent']);
    });
    expect(harness.store.getState().error).toBe(OFFLINE_TEXT);
    expect(harness.store.getState().errorKind).toBe('offline');
  });
});

describe('remise à zéro (conversation supprimée)', () => {
  it('arrête la réponse en cours, vide la conversation ouverte et ignore la suite du flux', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));
    await waitFor(() => {
      expect(harness.store.getState().messages[keyOfLast(harness.store)]?.id).toBe(ASSISTANT_ID);
    });
    const reads = countRequests(harness, 'GET', MESSAGES_PATH);

    harness.store.getState().reset();

    expect(stream.aborted()).toBe(true);
    expect(harness.store.getState()).toMatchObject({
      conversationId: null,
      keys: [],
      messages: {},
      loaded: false,
      replying: false,
      error: null,
      errorCode: null,
      errorKind: null,
    });
    stream.push(delta('trop tard'), done, { type: 'title', title: 'Ailleurs' });
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    harness.timers.advance(DELTA_FLUSH_MS);
    expect(harness.store.getState().keys).toEqual([]);
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.onTitle).not.toHaveBeenCalled();
    // Rien n'est relu : la conversation n'existe plus.
    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(reads);
  });

  it('efface l’erreur affichée', async () => {
    const harness = setup(() => OFFLINE_ERROR());
    await openConversation(harness);
    expect(harness.store.getState().error).not.toBeNull();

    harness.store.getState().reset();

    expect(harness.store.getState().error).toBeNull();
    expect(harness.store.getState().errorKind).toBeNull();
  });

  it('ignore une lecture des messages qui répond après', async () => {
    let answer: (response: Response) => void = () => undefined;
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : undefined,
    );
    const opening = openConversation(harness);
    await waitFor(() => {
      expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(1);
    });

    harness.store.getState().reset();
    answer(json({ messages: history }));
    await opening;

    expect(harness.store.getState().keys).toEqual([]);
    expect(harness.store.getState().loaded).toBe(false);
    expect(harness.store.getState().conversationId).toBeNull();
  });

  it('refuse ensuite tout envoi, jusqu’à l’ouverture d’une conversation', async () => {
    const harness = setup();
    await openConversation(harness);

    harness.store.getState().reset();

    expect(harness.store.getState().send('Encore là ?')).toBe(false);
    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    expect(harness.store.getState().send('Bonjour')).toBe(true);
  });
});

const CALL_A = '5d0f2c3a-1b4e-4f6a-8c7d-9e0f1a2b3c4d';
const CALL_B = '6e1a3d4b-2c5f-4a7b-9d8e-0f1a2b3c4d5e';
const ACTION_ID = '7f2b4e5c-3d6a-4b8c-8e9f-1a2b3c4d5e6f';

function toolStart(toolCallId: string, label: string): StreamEvent {
  return { type: 'tool-start', toolCallId, label };
}

function toolResult(toolCallId: string, label: string): StreamEvent {
  return { type: 'tool-result', toolCallId, label };
}

/** The activity of the last message shown: `[label, state]` for each tool bubble, in order. */
function bubbles(store: MessageStore): [string, string][] {
  const { keys, messages } = store.getState();
  const last = messages[keys.at(-1) ?? ''];
  return (last?.activity ?? []).flatMap((item) =>
    item.kind === 'tool' ? [[item.label, item.state] as [string, string]] : [],
  );
}

describe('bulles des outils pendant la réponse', () => {
  it('montre la bulle de l’outil en cours, puis la remplace par son libellé au passé', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    expect(bubbles(harness.store)).toEqual([]);

    stream.push(start, toolStart(CALL_A, 'regarde la météo à Villebidon'));
    await waitFor(() => {
      expect(bubbles(harness.store)).toEqual([['regarde la météo à Villebidon', 'running']]);
    });

    stream.push(toolResult(CALL_A, 'a regardé la météo à Villebidon'));
    await waitFor(() => {
      expect(bubbles(harness.store)).toEqual([['a regardé la météo à Villebidon', 'done']]);
    });

    stream.push(delta('Il fait beau.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Il fait beau.', 'complete']);
    expect(bubbles(harness.store)).toEqual([['a regardé la météo à Villebidon', 'done']]);
  });

  it.each([
    [
      'les deux départs, puis les deux résultats',
      [
        toolStart(CALL_A, 'regarde la date et l’heure'),
        toolStart(CALL_B, 'regarde la météo à Villebidon'),
        toolResult(CALL_B, 'a regardé la météo à Villebidon'),
        toolResult(CALL_A, 'a regardé la date et l’heure'),
      ],
    ],
    [
      'chaque départ suivi de son résultat',
      [
        toolStart(CALL_A, 'regarde la date et l’heure'),
        toolResult(CALL_A, 'a regardé la date et l’heure'),
        toolStart(CALL_B, 'regarde la météo à Villebidon'),
        toolResult(CALL_B, 'a regardé la météo à Villebidon'),
      ],
    ],
  ])('deux outils, %s : chaque résultat remplace sa propre bulle', async (_case, events) => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, ...events);

    await waitFor(() => {
      expect(bubbles(harness.store)).toEqual([
        ['a regardé la date et l’heure', 'done'],
        ['a regardé la météo à Villebidon', 'done'],
      ]);
    });
  });

  it('un résultat sans départ connu ajoute sa bulle, terminée', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, toolResult(CALL_A, 'a regardé la date et l’heure'));

    await waitFor(() => {
      expect(bubbles(harness.store)).toEqual([['a regardé la date et l’heure', 'done']]);
    });
  });

  it('une réponse sans outil n’a pas d’activité', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('Bonjour.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });

    const { keys, messages } = harness.store.getState();
    expect(messages[keys.at(-1) ?? '']?.activity).toBeUndefined();
  });

  it.each([
    [
      '« done »',
      (stream: FakeStream) => {
        stream.push(done);
      },
    ],
    [
      'une erreur',
      (stream: FakeStream) => {
        stream.push(llmError);
      },
    ],
    [
      'un stop',
      (_stream: FakeStream, store: MessageStore) => {
        store.getState().stop();
      },
    ],
  ])(
    'une bulle encore en cours à la fin du flux (%s) devient annulée',
    async (_case, end: (stream: FakeStream, store: MessageStore) => void) => {
      const harness = setup();
      await openConversation(harness);
      const stream = await sendAndConnect(harness);
      stream.push(
        start,
        toolStart(CALL_A, 'regarde la date et l’heure'),
        toolResult(CALL_A, 'a regardé la date et l’heure'),
        toolStart(CALL_B, 'regarde la météo à Villebidon'),
      );
      await waitFor(() => {
        expect(bubbles(harness.store)).toHaveLength(2);
      });

      end(stream, harness.store);

      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });
      expect(bubbles(harness.store)).toEqual([
        ['a regardé la date et l’heure', 'done'],
        ['regarde la météo à Villebidon', 'cancelled'],
      ]);
    },
  );

  it('une coupure annule la bulle en cours, jusqu’à la relecture des messages', async () => {
    const reads = laterReads();
    const harness = setup(reads.handler);
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, toolStart(CALL_A, 'regarde la météo à Villebidon'));
    await waitFor(() => {
      expect(bubbles(harness.store)).toHaveLength(1);
    });

    stream.close();

    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
    expect(bubbles(harness.store)).toEqual([['regarde la météo à Villebidon', 'cancelled']]);
  });
});

describe('action proposée pendant la réponse', () => {
  /** The action of the last message shown, if any. */
  function action(store: MessageStore) {
    const { keys, messages } = store.getState();
    return messages[keys.at(-1) ?? '']?.activity?.find((item) => item.kind === 'action');
  }

  const proposed: StreamEvent = {
    type: 'action-proposed',
    actionId: ACTION_ID,
    title: 'Ajouter un rendez-vous',
    detail: 'Mardi à 10 h, chez le dentiste de Villebidon.',
  };

  it.each([
    [true, 'approved'],
    [false, 'refused'],
  ] as const)(
    'garde l’action proposée, en attente, puis sa décision (accord : %s)',
    async (approved, decision) => {
      const harness = setup();
      await openConversation(harness);
      const stream = await sendAndConnect(harness);

      stream.push(start, toolStart(CALL_A, 'regarde la date et l’heure'), proposed);
      await waitFor(() => {
        expect(action(harness.store)).toEqual({
          kind: 'action',
          key: ACTION_ID,
          title: 'Ajouter un rendez-vous',
          detail: 'Mardi à 10 h, chez le dentiste de Villebidon.',
          decision: 'pending',
        });
      });
      // L'action prend sa place dans l'ordre de l'activité, après la bulle de l'outil.
      const { keys, messages } = harness.store.getState();
      expect(messages[keys.at(-1) ?? '']?.activity?.map((item) => item.kind)).toEqual([
        'tool',
        'action',
      ]);

      stream.push({ type: 'action-decided', actionId: ACTION_ID, approved });
      await waitFor(() => {
        expect(action(harness.store)).toMatchObject({ key: ACTION_ID, decision });
      });

      // Une action décidée garde sa décision à la fin de la réponse.
      stream.push(done);
      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });
      expect(action(harness.store)).toMatchObject({ key: ACTION_ID, decision });
    },
  );

  it('une action encore en attente à la fin du flux devient annulée', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, proposed);
    await waitFor(() => {
      expect(action(harness.store)).toMatchObject({ decision: 'pending' });
    });

    harness.store.getState().stop();

    expect(action(harness.store)).toMatchObject({ decision: 'cancelled' });
  });

  it('une décision pour une action inconnue ne change rien', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, proposed, {
      type: 'action-decided',
      actionId: CALL_A,
      approved: true,
    });
    stream.push(delta('Je propose.'));
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(2);
    });

    const { keys, messages } = harness.store.getState();
    expect(messages[keys.at(-1) ?? '']?.activity).toEqual([
      {
        kind: 'action',
        key: ACTION_ID,
        title: 'Ajouter un rendez-vous',
        detail: 'Mardi à 10 h, chez le dentiste de Villebidon.',
        decision: 'pending',
      },
    ]);
  });
});

describe('bulles des outils à la relecture', () => {
  it('relit les bulles enregistrées de chaque réponse, dans l’ordre', async () => {
    const withTools: Message = {
      ...message('assistant', 'Il fait beau à Villebidon.'),
      activity: [
        { label: 'a regardé la date et l’heure', state: 'done' },
        { label: 'regarde la météo à Villebidon', state: 'cancelled' },
        { label: 'regarde la météo à Villebidon', state: 'running' },
      ],
    };
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [message('user', 'Quel temps ?'), withTools] })
        : undefined,
    );

    await openConversation(harness);

    expect(bubbles(harness.store)).toEqual([
      ['a regardé la date et l’heure', 'done'],
      ['regarde la météo à Villebidon', 'cancelled'],
      ['regarde la météo à Villebidon', 'running'],
    ]);
    const keys = harness.store.getState().messages[withTools.id]?.activity?.map((item) => item.key);
    expect(new Set(keys).size).toBe(3);
    expect(harness.store.getState().messages[history[0]?.id ?? '']).toBeUndefined();
  });

  it('un message sans activité n’en a pas', async () => {
    const harness = setup();

    await openConversation(harness);

    for (const item of Object.values(harness.store.getState().messages)) {
      expect(item.activity).toBeUndefined();
    }
  });
});

describe('activityFromServer', () => {
  it('ne garde que les bulles d’outils, et ignore une entrée d’un autre genre', () => {
    const activity = [
      { label: 'a regardé la date et l’heure', state: 'done' },
      { kind: 'action', actionId: ACTION_ID, title: 'Ajouter', detail: 'Mardi', state: 'done' },
      { kind: 'inconnu' },
      null,
      { label: 'regarde la météo à Villebidon', state: 'cancelled' },
    ] as unknown as NonNullable<Message['activity']>;

    expect(activityFromServer(activity)).toEqual([
      { kind: 'tool', key: 'tool-0', label: 'a regardé la date et l’heure', state: 'done' },
      { kind: 'tool', key: 'tool-4', label: 'regarde la météo à Villebidon', state: 'cancelled' },
    ]);
  });

  it('rend « undefined » sans activité, ou quand aucune entrée n’est une bulle d’outil', () => {
    expect(activityFromServer(undefined)).toBeUndefined();
    expect(
      activityFromServer([{ kind: 'action' }] as unknown as NonNullable<Message['activity']>),
    ).toBeUndefined();
  });
});

describe('bulles des outils pendant une reprise', () => {
  const toolHistory: Message[] = [
    message('user', 'Quel temps ?'),
    {
      ...message('assistant', 'Ancien texte', 'interrupted'),
      activity: [{ label: 'a regardé la date et l’heure', state: 'done' }],
    },
  ];

  it('garde les anciennes bulles jusqu’au premier outil de la nouvelle réponse', async () => {
    const harness = setupRetry(laterReads(toolHistory));
    await openConversation(harness);
    const stream = await retryAndConnect(harness);
    stream.push(start);
    expect(bubbles(harness.store)).toEqual([['a regardé la date et l’heure', 'done']]);

    stream.push(toolStart(CALL_A, 'regarde la météo à Villebidon'));

    await waitFor(() => {
      expect(bubbles(harness.store)).toEqual([['regarde la météo à Villebidon', 'running']]);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'retrying']);
  });

  it('sans outil, le premier texte visible efface les anciennes bulles', async () => {
    const harness = setupRetry(laterReads(toolHistory));
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    stream.push(start, delta('Nouveau'));
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(2);
    });
    harness.timers.advance(DELTA_FLUSH_MS);

    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Nouveau', 'streaming']);
    expect(bubbles(harness.store)).toEqual([]);
    // Absente, pas une liste vide : comme un message relu sans outil.
    const { keys, messages } = harness.store.getState();
    expect(messages[keys.at(-1) ?? '']?.activity).toBeUndefined();
  });

  it('arrêtée avant tout texte visible, la reprise rend les anciennes bulles', async () => {
    const harness = setupRetry(laterReads(toolHistory));
    await openConversation(harness);
    const stream = await retryAndConnect(harness);
    stream.push(start, toolStart(CALL_A, 'regarde la météo à Villebidon'));
    await waitFor(() => {
      expect(bubbles(harness.store)).toEqual([['regarde la météo à Villebidon', 'running']]);
    });

    harness.store.getState().stop();

    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
    expect(bubbles(harness.store)).toEqual([['a regardé la date et l’heure', 'done']]);
  });
});
