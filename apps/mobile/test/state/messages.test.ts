import { MAX_MESSAGE_LENGTH } from '@murphy/shared';
import { waitFor } from '@testing-library/react-native';

import { createApiClient, type Settings } from '../../src/api/client';
import type { StreamDeps } from '../../src/api/stream';
import { createMessageStore, DELTA_FLUSH_MS, type MessageStore } from '../../src/state/messages';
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
const MESSAGES_PATH = `/conversations/${CONVERSATION_ID}/messages`;

interface Harness {
  store: MessageStore;
  timers: ManualTimers;
  requests: Request[];
  /** The SSE answers given so far, in order. */
  streams: FakeStream[];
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
    if (request.method === 'POST' && request.path.endsWith('/messages')) {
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
  const store = createMessageStore({
    api: createApiClient({ getSettings, fetch: fetchMock, timers }),
    stream,
    timers,
  });
  return { store, timers, requests, streams };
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
  it('charge les messages dans l’ordre du serveur, et le titre', async () => {
    const harness = setup();

    await openConversation(harness);

    const state = harness.store.getState();
    expect(state.conversationId).toBe(CONVERSATION_ID);
    expect(state.loaded).toBe(true);
    expect(state.title).toBe('Recettes');
    expect(state.keys).toEqual(history.map((m) => m.id));
    expect(shown(harness.store)).toEqual([
      ['user', 'Une recette de crêpes ?', 'complete'],
      ['assistant', 'Voici…', 'complete'],
    ]);
    expect(state.messages[history[0]?.id ?? '']).toMatchObject({ id: history[0]?.id });
  });

  it('n’a pas de titre quand la conversation n’en a pas encore', async () => {
    const harness = setup();

    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(harness.store.getState().title).toBeNull();
    expect(harness.store.getState().keys).toEqual([]);
    expect(harness.store.getState().loaded).toBe(true);
  });

  it('affiche le message d’erreur quand le serveur est injoignable', async () => {
    const harness = setup(() => Promise.reject(new TypeError('Network request failed')));

    await openConversation(harness);

    const state = harness.store.getState();
    expect(state.loaded).toBe(false);
    expect(state.error).toBe('Murphy fait dodo : impossible de joindre le serveur.');
    expect(state.redirect).toBeNull();
  });

  it('demande les Réglages quand le code d’accès est refusé', async () => {
    const harness = setup(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));

    await openConversation(harness);

    expect(harness.store.getState().redirect).toBe('unauthorized');
    expect(harness.store.getState().error).toBe("Code d'accès incorrect.");
  });

  it('demande la liste des conversations quand la conversation n’existe plus', async () => {
    const harness = setup((request) =>
      request.path === MESSAGES_PATH
        ? envelope(404, 'not_found', 'Conversation introuvable.')
        : undefined,
    );

    await openConversation(harness);

    expect(harness.store.getState().redirect).toBe('not_found');
  });

  it('« clearRedirect » oublie la redirection demandée', async () => {
    const harness = setup(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));
    await openConversation(harness);

    harness.store.getState().clearRedirect();

    expect(harness.store.getState().redirect).toBeNull();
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
    expect(harness.store.getState().title).toBeNull();
  });

  it('« reload » relit les messages de la conversation ouverte', async () => {
    const harness = setup();
    await openConversation(harness);

    await harness.store.getState().reload();

    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(2);
    expect(harness.store.getState().loaded).toBe(true);
    expect(harness.store.getState().error).toBeNull();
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
    expect(harness.store.getState().title).toBe('Recettes');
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

  it('applique le titre reçu après « done »', async () => {
    const harness = setup();
    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    const stream = await sendAndConnect(harness);

    stream.push(start, delta('Oui.'), done, { type: 'title', title: 'Gaufres' });
    stream.close();

    await waitFor(() => {
      expect(harness.store.getState().title).toBe('Gaufres');
    });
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
      expect(harness.store.getState().title).toBe('Deux questions');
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

  it('échec avant le flux : garde le message, retire la réponse vide et affiche l’erreur', async () => {
    const harness = setup((request) =>
      request.method === 'POST'
        ? Promise.reject(new TypeError('Network request failed'))
        : undefined,
    );
    await openConversation(harness);

    harness.store.getState().send('Et des gaufres ?');

    await waitFor(() => {
      expect(harness.store.getState().error).toBe(
        'Murphy fait dodo : impossible de joindre le serveur.',
      );
    });
    expect(shown(harness.store).at(-1)).toEqual(['user', 'Et des gaufres ?', 'complete']);
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.store.getState().redirect).toBeNull();
  });

  it.each([
    [401, 'unauthorized', "Code d'accès incorrect.", 'unauthorized'],
    [404, 'not_found', 'Conversation introuvable.', 'not_found'],
  ] as const)(
    'échec %i avant le flux : demande la redirection « %s »',
    async (status, code, text, redirect) => {
      const harness = setup((request) =>
        request.method === 'POST' ? envelope(status, code, text) : undefined,
      );
      await openConversation(harness);

      harness.store.getState().send('Et des gaufres ?');

      await waitFor(() => {
        expect(harness.store.getState().redirect).toBe(redirect);
      });
      expect(harness.store.getState().error).toBe(text);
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
    expect(state.title).toBeNull();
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
  });

  it('ignore le titre d’une conversation quittée pendant qu’il arrivait', async () => {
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

    expect(harness.store.getState().title).toBe('Recettes');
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

function keyOfLast(store: MessageStore): string {
  const key = store.getState().keys.at(-1);
  if (key === undefined) throw new Error('Aucun message');
  return key;
}
