import {
  MAX_MESSAGE_LENGTH,
  MAX_TOOL_CALLS_PER_REPLY,
  type Action,
  type Message,
  type StreamEvent,
} from '@murphy/shared';
import { waitFor } from '@testing-library/react-native';

import { createApiClient, type Settings } from '../../src/api/client';
import type { ActionClient } from '../../src/api/actions';
import type { StreamDeps } from '../../src/api/stream';
import { createActionCardHandlers } from '../../src/state/actionCard';
import {
  ACTION_POLL_MS,
  createMessageStore,
  DELTA_FLUSH_MS,
  documentsAnswered,
  isLive,
  MAX_ACTION_POLLS,
  photosAnswered,
  REPLY_POLL_MS,
  SOURCES_FLUSH_MS,
  type ChatMessage,
  type MessageStore,
  type MessageStoreDeps,
  WAITING_HOLD_AFTER_STOP_MS,
} from '../../src/state/messages';
import { memoryChatOutbox, type ChatOutbox } from '../../src/state/chatOutbox';
import { onListsChanged } from '../../src/state/listsRefresh';
import { onMealsChanged } from '../../src/state/mealsRefresh';
import { onRemindersChanged } from '../../src/state/remindersRefresh';
import {
  ACTION_ID,
  ASSISTANT_ID,
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  USER_ID,
  conversation,
  createdIssue,
  delta,
  issueAction,
  done,
  envelope,
  fakeStream,
  hang,
  json,
  listCard,
  message,
  reminderCard,
  serve,
  conversationSource,
  source,
  sourcesEvent,
  start,
  timerCard,
  toolCallId,
  toolResult,
  toolStart,
  type FakeStream,
  type Handler,
  type Request,
} from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';
import { mailShowCard } from '../mailFixtures';
import { recipeSummary } from '../recipesFixtures';

import { manualTimers, type ManualTimers } from '../timers';

/** The card of a slot Murphy changed directly (#602). */
const MEAL_CHANGED = {
  action: 'changed' as const,
  date: '2027-01-05',
  meal: 'dinner' as const,
  before: null,
  after: { kind: 'text' as const, title: 'Resto' },
};

const BASE = TEST_SETTINGS.serverUrl;
const OFFLINE_ERROR = () => Promise.reject(new TypeError('Network request failed'));
const MESSAGES_PATH = `/conversations/${CONVERSATION_ID}/messages`;
const STOP_PATH = `/conversations/${CONVERSATION_ID}/stop`;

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
  /** Each reply of Murphy's brought to its end. */
  onReplyComplete: jest.MockedFunction<NonNullable<MessageStoreDeps['onReplyComplete']>>;
}

const history = [message('user', 'Une recette de crêpes ?'), message('assistant', 'Voici…')];

/**
 * A store wired to a fake server. By default, the conversation holds `history`, and each send
 * opens a stream that the test feeds by hand. `handler` answers first; `undefined` falls back.
 */
function setup(
  handler?: (request: Request) => Response | Promise<Response> | undefined,
  extra: Partial<MessageStoreDeps> = {},
): Harness {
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
    if (request.method === 'POST' && request.path.endsWith('/stop'))
      return new Response(null, { status: 204 });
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
  const onReplyComplete: Harness['onReplyComplete'] = jest.fn();
  const store = createMessageStore({
    api: createApiClient({ getSettings, fetch: fetchMock, timers }),
    stream,
    timers,
    onTitle,
    onFailure,
    onSuccess,
    onReplyComplete,
    ...extra,
  });
  return { store, timers, requests, streams, onTitle, onFailure, onSuccess, onReplyComplete };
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

  it('garde les photos d’un message du propriétaire, dans l’ordre d’envoi ; sans photo, aucune liste', async () => {
    const photos = [
      { id: '00000000-0000-4000-8000-0000000000a2', width: 900, height: 1600 },
      { id: '00000000-0000-4000-8000-0000000000a1', width: 1600, height: 1200 },
    ];
    const withPhotos = { ...message('user', ''), photos };
    const reply = message('assistant', 'Deux étiquettes.');
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [withPhotos, reply] })
        : undefined,
    );

    await openConversation(harness);

    const { messages } = harness.store.getState();
    expect(messages[withPhotos.id]?.photos).toEqual(photos);
    expect(messages[reply.id]).not.toHaveProperty('photos');
  });

  it('garde les documents d’un message du propriétaire, dans l’ordre d’envoi ; sans document, aucune liste', async () => {
    const documents = [
      {
        id: '00000000-0000-4000-8000-0000000000d2',
        name: 'budget-2026.xlsx',
        kind: 'sheet' as const,
        bytes: 38000,
        sheets: 3,
      },
      {
        id: '00000000-0000-4000-8000-0000000000d1',
        name: 'contrat.pdf',
        kind: 'pdf' as const,
        bytes: 1200000,
        pages: 12,
      },
    ];
    const withDocuments = { ...message('user', 'Lis'), documents };
    const reply = message('assistant', 'Deux documents.');
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [withDocuments, reply] })
        : undefined,
    );

    await openConversation(harness);

    const { messages } = harness.store.getState();
    expect(messages[withDocuments.id]?.documents).toEqual(documents);
    expect(messages[reply.id]).not.toHaveProperty('documents');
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

  it('un message dit à voix haute (mains libres) demande une réponse orale (#415)', async () => {
    const harness = setup();
    await openConversation(harness);

    expect(harness.store.getState().send('Et demain ?', [], [], { spoken: true })).toBe(true);
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });

    const post = harness.requests.find((r) => r.method === 'POST');
    expect(post).toMatchObject({ body: { content: 'Et demain ?', spoken: true } });
  });

  it('le premier message d’une conversation peut aussi être dit à voix haute (#415)', async () => {
    const harness = setup();

    harness.store.getState().sendFirst(OTHER_CONVERSATION_ID, 'Bonjour', [], [], { spoken: true });
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });

    const post = harness.requests.find((r) => r.method === 'POST');
    expect(post).toMatchObject({ body: { content: 'Bonjour', spoken: true } });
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

  it('dit qu’une réponse est complète quand son flux touche à sa fin : les notifications suivent', async () => {
    // Un outil de rappel peut avoir touché les rappels : la synchronisation repart alors.
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    expect(harness.onReplyComplete).not.toHaveBeenCalled();

    stream.push(start, delta('Bien sûr !'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(harness.onReplyComplete).toHaveBeenCalledTimes(1);
  });

  it('ne dit rien quand le flux échoue : rien ne dit que les rappels ont bougé', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, { type: 'error', code: 'internal', message: 'Panne.' });
    stream.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(harness.onReplyComplete).not.toHaveBeenCalled();
  });

  it('prévient que les listes ont bougé, à la fin d’une réponse dont un outil des listes a agi (#277)', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'ajoute des éléments à « Courses »', 'lists'),
      toolResult(1, 'a ajouté des éléments à « Courses »', {
        tool: 'lists',
        list: listCard('added', 'Courses', [{ text: 'Lait' }]),
      }),
      delta('C’est noté.'),
    );
    await waitFor(() => {
      const { keys, messages } = harness.store.getState();
      expect(messages[keys.at(-1) ?? '']?.activity?.[0]?.state).toBe('done');
    });
    // Pas avant la fin de la réponse : les pages se relisent une fois.
    expect(listener).not.toHaveBeenCalled();
    stream.push(done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('ne prévient pas d’une réponse qui n’a pas touché aux listes', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'cherche « crêpes » sur internet', 'web_search'),
      toolResult(1, 'a cherché « crêpes » sur internet', { tool: 'web_search' }),
      delta('Voici.'),
      done,
    );
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(listener).not.toHaveBeenCalled();
    stop();
  });

  it('ne prévient pas d’un outil des listes qui a échoué', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'ajoute des éléments à « Courses »', 'lists'),
      toolResult(1, 'n’a pas pu ajouter à « Courses »', { tool: 'lists', state: 'failed' }),
      delta('Raté.'),
      done,
    );
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(listener).not.toHaveBeenCalled();
    stop();
  });

  it.each([
    ['une erreur', { type: 'error', code: 'internal', message: 'Panne.' } as const],
    ['une coupure', null],
  ])(
    'prévient aussi d’une réponse finie par %s après qu’un outil des listes a agi',
    async (_case, last) => {
      const listener = jest.fn();
      const stop = onListsChanged(listener);
      const harness = setup();
      await openConversation(harness);
      const stream = await sendAndConnect(harness);

      stream.push(
        start,
        toolStart(1, 'ajoute des éléments à « Courses »', 'lists'),
        toolResult(1, 'a ajouté des éléments à « Courses »', {
          tool: 'lists',
          list: listCard('added', 'Courses', [{ text: 'Lait' }]),
        }),
        ...(last === null ? [] : [last]),
      );
      stream.close();
      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });
      await waitFor(() => {
        expect(listener).toHaveBeenCalledTimes(1);
      });
      stop();
    },
  );

  it('garde les cartes d’un rappel et d’un minuteur sur leurs étapes (#283)', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'crée un rappel', 'reminders'),
      toolResult(1, 'a créé le rappel', { tool: 'reminders', reminder: reminderCard() }),
      toolStart(2, 'lance un minuteur', 'timers'),
      toolResult(2, 'a lancé un minuteur', { tool: 'timers', timer: timerCard() }),
      delta('C’est fait.'),
      done,
    );
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    const { keys, messages } = harness.store.getState();
    const activity = messages[keys.at(-1) ?? '']?.activity ?? [];
    expect(activity[0]?.reminder).toEqual(reminderCard());
    expect(activity[1]?.timer).toEqual(timerCard());
  });

  it('garde la carte des mails sur son étape (#441)', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'montre les mails', 'gmail_show'),
      toolResult(1, 'a montré les mails', { tool: 'gmail_show', mail: mailShowCard() }),
      delta('Voici le devis.'),
      done,
    );
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    const { keys, messages } = harness.store.getState();
    const activity = messages[keys.at(-1) ?? '']?.activity ?? [];
    expect(activity[0]?.mail).toEqual(mailShowCard());
  });

  it('garde la carte du carnet de recettes sur son étape (#587)', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    const recipe = { action: 'found' as const, recipes: [recipeSummary(1)] };

    stream.push(
      start,
      toolStart(1, 'cherche dans ton carnet', 'recipes'),
      toolResult(1, 'a cherché dans ton carnet', { tool: 'recipes', recipe }),
      delta('Dans ton carnet :'),
      done,
    );
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    const { keys, messages } = harness.store.getState();
    const activity = messages[keys.at(-1) ?? '']?.activity ?? [];
    expect(activity[0]?.recipe).toEqual(recipe);
  });

  it('garde la carte de la semaine des repas sur son étape (#602)', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'change mardi soir', 'meals'),
      toolResult(1, 'a mis « Resto » mardi soir', { tool: 'meals', meal: MEAL_CHANGED }),
      delta('C’est fait.'),
      done,
    );
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    const { keys, messages } = harness.store.getState();
    const activity = messages[keys.at(-1) ?? '']?.activity ?? [];
    expect(activity[0]?.meal).toEqual(MEAL_CHANGED);
  });

  it('prévient que la semaine a bougé, une fois, à la fin d’une réponse qui a changé une case (#602)', async () => {
    const listener = jest.fn();
    const stop = onMealsChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'lit la semaine', 'meals'),
      toolResult(1, 'a lu la semaine', { tool: 'meals' }),
      toolStart(2, 'change mardi soir', 'meals'),
      toolResult(2, 'a mis « Resto » mardi soir', { tool: 'meals', meal: MEAL_CHANGED }),
    );
    await waitFor(() => {
      const { keys, messages } = harness.store.getState();
      expect(messages[keys.at(-1) ?? '']?.activity?.[1]?.state).toBe('done');
    });
    expect(listener).not.toHaveBeenCalled();
    stream.push(delta('C’est fait.'), done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('ne prévient pas la semaine d’une réponse qui n’a fait que la lire', async () => {
    const listener = jest.fn();
    const stop = onMealsChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'lit la semaine', 'meals'),
      toolResult(1, 'a lu la semaine', { tool: 'meals' }),
      delta('Rien de prévu.'),
      done,
    );
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(listener).not.toHaveBeenCalled();
    stop();
  });

  it.each([
    ['un rappel', 'reminders'],
    ['un minuteur', 'timers'],
  ])(
    'prévient que les rappels ont bougé, une fois, à la fin d’une réponse qui a touché %s (#283)',
    async (_case, tool) => {
      const listener = jest.fn();
      const stop = onRemindersChanged(listener);
      const harness = setup();
      await openConversation(harness);
      const stream = await sendAndConnect(harness);

      stream.push(start, toolStart(1, 'agit', tool), toolResult(1, 'a agi', { tool }));
      await waitFor(() => {
        const { keys, messages } = harness.store.getState();
        expect(messages[keys.at(-1) ?? '']?.activity?.[0]?.state).toBe('done');
      });
      expect(listener).not.toHaveBeenCalled();
      stream.push(delta('Voilà.'), done);
      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });
      expect(listener).toHaveBeenCalledTimes(1);
      stop();
    },
  );

  it('ne prévient pas les rappels d’une réponse sans outil des rappels, ni d’un échec', async () => {
    const listener = jest.fn();
    const stop = onRemindersChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'ajoute à « Courses »', 'lists'),
      toolResult(1, 'a ajouté', { tool: 'lists' }),
      toolStart(2, 'crée un rappel', 'reminders'),
      toolResult(2, 'n’a pas pu créer le rappel', { tool: 'reminders', state: 'failed' }),
      delta('Raté.'),
      done,
    );
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(listener).not.toHaveBeenCalled();
    stop();
  });

  it('resynchronise aussi après une réponse coupée dont un outil a créé un rappel (#283)', async () => {
    const listener = jest.fn();
    const stop = onRemindersChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'crée un rappel', 'reminders'),
      toolResult(1, 'a créé le rappel', { tool: 'reminders', reminder: reminderCard() }),
      { type: 'error', code: 'internal', message: 'Panne.' },
    );
    stream.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    await waitFor(() => {
      expect(listener).toHaveBeenCalledTimes(1);
    });
    // Le serveur garde le rappel créé : le téléphone doit le programmer quand même.
    expect(harness.onReplyComplete).toHaveBeenCalledTimes(1);
    stop();
  });

  it('resynchronise aussi quand une autre discussion s’ouvre après qu’un outil a créé un rappel (#283)', async () => {
    const listener = jest.fn();
    const stop = onRemindersChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'crée un rappel', 'reminders'),
      toolResult(1, 'a créé le rappel', { tool: 'reminders', reminder: reminderCard() }),
    );
    await waitFor(() => {
      const { keys, messages } = harness.store.getState();
      expect(messages[keys.at(-1) ?? '']?.activity?.[0]?.state).toBe('done');
    });
    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    await waitFor(() => {
      expect(harness.onReplyComplete).toHaveBeenCalledTimes(1);
    });
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('prévient que les listes ont bougé quand une autre discussion s’ouvre après qu’un outil des listes a agi (#342)', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'ajoute des éléments à « Courses »', 'lists'),
      toolResult(1, 'a ajouté des éléments à « Courses »', {
        tool: 'lists',
        list: listCard('added', 'Courses', [{ text: 'Lait' }]),
      }),
    );
    await waitFor(() => {
      const { keys, messages } = harness.store.getState();
      expect(messages[keys.at(-1) ?? '']?.activity?.[0]?.state).toBe('done');
    });
    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    // Le serveur garde ce que l'outil a fait : les pages des listes se relisent quand même.
    await waitFor(() => {
      expect(listener).toHaveBeenCalledTimes(1);
    });
    stop();
  });

  it('ne prévient pas d’une réponse en erreur sans outil des listes', async () => {
    const listener = jest.fn();
    const stop = onListsChanged(listener);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(start, { type: 'error', code: 'internal', message: 'Panne.' });
    stream.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(listener).not.toHaveBeenCalled();
    stop();
  });

  it('une page qui ne suit plus les listes n’est plus prévenue', async () => {
    const left = jest.fn();
    const kept = jest.fn();
    onListsChanged(left)();
    const stop = onListsChanged(kept);
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    stream.push(
      start,
      toolStart(1, 'coche « Lait »', 'lists'),
      toolResult(1, 'a coché « Lait »', {
        tool: 'lists',
        list: listCard('checked', 'Courses', [{ text: 'Lait', checked: true }]),
      }),
      done,
    );
    await waitFor(() => {
      expect(kept).toHaveBeenCalledTimes(1);
    });
    expect(left).not.toHaveBeenCalled();
    stop();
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
    // Once the stop asked of the server is answered (#526).
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(0);
    });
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

  it('stop : demande au serveur d’arrêter la réponse, qui ne s’arrête plus quand l’appli part (#526)', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));
    await waitFor(() => {
      expect(harness.store.getState().messages[keyOfLast(harness.store)]?.id).toBe(ASSISTANT_ID);
    });

    harness.store.getState().stop();

    await waitFor(() => {
      expect(countRequests(harness, 'POST', STOP_PATH)).toBe(1);
    });
  });

  it('ouvrir une autre discussion pendant une réponse ne l’arrête pas sur le serveur (#526)', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    stream.push(start, delta('Bien '));

    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(stream.aborted()).toBe(true);
    expect(countRequests(harness, 'POST', STOP_PATH)).toBe(0);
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

  describe('réponse que le serveur écrit encore (#526)', () => {
    const question = message('user', 'Et des gaufres ?');
    const writing = { ...message('assistant', '', 'interrupted'), replying: true as const };
    const written = { ...writing, content: 'Voici les gaufres.', status: 'complete' as const };
    delete (written as Partial<typeof written>).replying;

    /** The server holds `reads[n]` at the n-th read of the conversation, the last one after. */
    function serverReads(reads: Message[][]) {
      let count = 0;
      return (request: Request) => {
        if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
        const messages = reads[Math.min(count, reads.length - 1)] ?? [];
        count += 1;
        return json({ messages });
      };
    }

    it('coupure : la réponse s’affiche en cours, sans « Réessayer », puis finie à la relecture', async () => {
      const harness = setup(
        serverReads([history, [...history, question, writing], [...history, question, written]]),
      );
      await openConversation(harness);
      const stream = await sendAndConnect(harness);
      stream.push(start, delta('Bien '));
      stream.close();

      await waitFor(() => {
        expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'streaming']);
      });
      // Murphy écrit encore : l'envoi attend, et le bouton reste un bouton stop.
      expect(harness.store.getState().replying).toBe(true);
      expect(harness.store.getState().send('Encore ?')).toBe(false);

      harness.timers.advance(REPLY_POLL_MS);

      await waitFor(() => {
        expect(shown(harness.store).at(-1)).toEqual([
          'assistant',
          'Voici les gaufres.',
          'complete',
        ]);
      });
      expect(harness.store.getState().replying).toBe(false);
      expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(3);
      expect(harness.timers.pending()).toBe(0);
    });

    it('rouvrir la discussion montre la réponse en cours, puis sa suite', async () => {
      const harness = setup(
        serverReads([
          [...history, question, writing],
          [...history, question, written],
        ]),
      );

      await openConversation(harness);

      expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'streaming']);
      expect(harness.store.getState().replying).toBe(true);
      harness.timers.advance(REPLY_POLL_MS);
      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });
      expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Voici les gaufres.', 'complete']);
    });

    /** The server answers `reads` in order while `online()`, offline otherwise. */
    function flakyServer(online: () => boolean) {
      let count = 0;
      return (request: Request) => {
        if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
        if (!online()) return OFFLINE_ERROR();
        count += 1;
        return json({
          messages: count === 1 ? [...history, question, writing] : [...history, question, written],
        });
      };
    }

    it('sur échec, relit de moins en moins souvent, 30 s au plus, sans redire l’erreur', async () => {
      let online = true;
      const harness = setup(flakyServer(() => online));
      await openConversation(harness);
      online = false;
      const reads = () => countRequests(harness, 'GET', MESSAGES_PATH);

      // 2 s, puis 4, 8, 16, et 30 s au plus.
      for (const [index, delay] of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000].entries()) {
        harness.timers.advance(delay - 1);
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
        expect(reads()).toBe(index + 1);
        harness.timers.advance(1);
        await waitFor(() => {
          expect(reads()).toBe(index + 2);
        });
      }
      await waitFor(() => {
        expect(harness.store.getState().errorKind).toBe('offline');
      });
      // L'erreur n'est dite qu'une fois, pas à chaque relecture.
      expect(harness.onFailure).toHaveBeenCalledTimes(1);
      expect(harness.store.getState().replying).toBe(true);
    });

    it('le retour du réseau relit aussitôt, sans attendre la prochaine relecture', async () => {
      let online = true;
      const harness = setup(flakyServer(() => online));
      await openConversation(harness);
      online = false;
      harness.timers.advance(REPLY_POLL_MS);
      await waitFor(() => {
        expect(harness.store.getState().errorKind).toBe('offline');
      });
      online = true;

      // Ce que fait la reconnexion (`refresh`).
      await harness.store.getState().reload();

      expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Voici les gaufres.', 'complete']);
      expect(harness.store.getState().replying).toBe(false);
      expect(harness.store.getState().error).toBeNull();
      expect(harness.timers.pending()).toBe(0);
    });

    it('revenir sur la discussion relit aussitôt', async () => {
      const harness = setup(
        serverReads([
          [...history, question, writing],
          [...history, question, written],
        ]),
      );
      await openConversation(harness);

      await openConversation(harness);

      expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Voici les gaufres.', 'complete']);
      expect(harness.store.getState().replying).toBe(false);
    });

    describe('un tour demandé pendant ce temps (mail, briefing…)', () => {
      const MAIL_PATH = `/conversations/${CONVERSATION_ID}/mail-turn`;

      function setupMail(refusal?: () => Response) {
        const streams: FakeStream[] = [];
        /** The server is done with the reply. */
        let over = false;
        const harness = setup((request) => {
          if (request.method === 'POST' && request.path === MAIL_PATH) {
            if (refusal !== undefined) return refusal();
            const stream = fakeStream(request.signal);
            streams.push(stream);
            return stream.response;
          }
          if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
          return json({ messages: [...history, question, over ? written : writing] });
        });
        const finish = () => {
          over = true;
        };
        return { harness, streams, finish };
      }

      it('attend la fin de la réponse au lieu d’être perdu', async () => {
        const { harness, streams, finish } = setupMail();
        await openConversation(harness);

        await expect(
          harness.store.getState().startTurn(CONVERSATION_ID, { reason: 'mail' }),
        ).resolves.toBe(true);
        expect(countRequests(harness, 'POST', MAIL_PATH)).toBe(0);

        finish();
        harness.timers.advance(REPLY_POLL_MS);

        await waitFor(() => {
          expect(streams).toHaveLength(1);
        });
        expect(countRequests(harness, 'POST', MAIL_PATH)).toBe(1);
      });

      it('n’est mis qu’une fois en attente', async () => {
        const { harness, streams, finish } = setupMail();
        await openConversation(harness);
        const store = harness.store.getState();

        await store.startTurn(CONVERSATION_ID, { reason: 'mail' });
        await expect(store.startTurn(CONVERSATION_ID, { reason: 'mail' })).resolves.toBe(false);
        finish();
        harness.timers.advance(REPLY_POLL_MS);

        await waitFor(() => {
          expect(streams).toHaveLength(1);
        });
        const stream = streams[0];
        if (stream === undefined) throw new Error('Flux absent');
        stream.push(
          { type: 'start', assistantMessageId: ASSISTANT_ID },
          delta('Deux mails.'),
          done,
        );
        stream.close();
        await waitFor(() => {
          expect(harness.store.getState().replying).toBe(false);
        });
        expect(countRequests(harness, 'POST', MAIL_PATH)).toBe(1);
      });

      it('refusé ensuite parce que déjà fait (409), il ne dit pas d’erreur', async () => {
        const { harness, finish } = setupMail(() =>
          envelope(409, 'conflict', 'Murphy a déjà répondu.'),
        );
        await openConversation(harness);
        await harness.store.getState().startTurn(CONVERSATION_ID, { reason: 'mail' });

        finish();
        harness.timers.advance(REPLY_POLL_MS);

        // Une seconde fois après 300 ms, comme tout 409 (`CONFLICT_RETRY_DELAY_MS`).
        await waitFor(() => {
          expect(countRequests(harness, 'POST', MAIL_PATH)).toBe(2);
        });
        await waitFor(() => {
          expect(harness.store.getState().replying).toBe(false);
        });
        expect(harness.store.getState().error).toBeNull();
        expect(shown(harness.store).at(-1)).toEqual([
          'assistant',
          'Voici les gaufres.',
          'complete',
        ]);
      });
    });

    it('stop : demande l’arrêt au serveur, puis relit aussitôt', async () => {
      const stopped = { ...written, content: '', status: 'interrupted' as const };
      const harness = setup(
        serverReads([
          [...history, question, writing],
          [...history, question, stopped],
        ]),
      );
      await openConversation(harness);

      harness.store.getState().stop();

      await waitFor(() => {
        expect(shown(harness.store).at(-1)).toEqual(['assistant', '', 'interrupted']);
      });
      expect(countRequests(harness, 'POST', STOP_PATH)).toBe(1);
      expect(harness.store.getState().replying).toBe(false);
      expect(harness.timers.pending()).toBe(0);
    });

    it('quitter la discussion arrête de la relire', async () => {
      const harness = setup(serverReads([[...history, question, writing]]));
      await openConversation(harness);

      await harness.store.getState().open(OTHER_CONVERSATION_ID);
      harness.timers.advance(REPLY_POLL_MS);

      expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(1);
      expect(harness.store.getState().replying).toBe(false);
    });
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
    // Once the stop asked of the server is answered (#526).
    await waitFor(() => {
      expect(harness.timers.pending()).toBe(0);
    });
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

describe('sources citées', () => {
  const recettes = source(1, 'recettes.exemple.test', 'Recette des crêpes');
  const blog = source(2, 'blog.exemple.test', 'Un blog de cuisine');
  const ville = source(3, 'villefictive.exemple.test', 'Les crêpes de Villefictive');

  /** The sources the last message shows, `undefined` when it has none. */
  function lastSources(harness: Harness) {
    return harness.store.getState().messages[keyOfLast(harness.store)]?.sources;
  }

  function lastHasNoSources(harness: Harness): void {
    expect(harness.store.getState().messages[keyOfLast(harness.store)]).not.toHaveProperty(
      'sources',
    );
  }

  async function push(stream: FakeStream, ...events: StreamEvent[]): Promise<void> {
    stream.push(...events);
    await tick();
  }

  it('relit une conversation : le texte et les sources enregistrés, tels quels', async () => {
    // Enregistrés déjà renumérotés par le serveur : l'appli ne les renumérote pas.
    const saved = { ...message('assistant', 'Pâte [1], beurre salé [2].'), sources: [ville, blog] };
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [message('user', 'Des crêpes ?'), saved] })
        : undefined,
    );

    await openConversation(harness);

    expect(harness.store.getState().messages[saved.id]).toMatchObject({
      content: 'Pâte [1], beurre salé [2].',
      sources: [ville, blog],
    });
  });

  it('relit une conversation : une discussion citée est gardée avec les pages web, telle quelle', async () => {
    const discussion = conversationSource(1);
    const saved = {
      ...message('assistant', 'Le far [1], beurre salé [2].'),
      sources: [discussion, blog],
    };
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [message('user', 'Le far ?'), saved] })
        : undefined,
    );

    await openConversation(harness);

    expect(harness.store.getState().messages[saved.id]?.sources).toEqual([discussion, blog]);
  });

  it('en direct comme au rechargement : une discussion citée est numérotée avec les pages web', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(
      stream,
      start,
      sourcesEvent(recettes, blog, conversationSource(3)),
      delta('Le far [3], la pâte [1].'),
    );
    harness.timers.advance(SOURCES_FLUSH_MS);

    // What the server saves when the reply stops, and the app reads back on reload.
    expect(shown(harness.store).at(-1)).toEqual([
      'assistant',
      'Le far [1], la pâte [2].',
      'streaming',
    ]);
    expect(lastSources(harness)).toEqual([conversationSource(1), { ...recettes, number: 2 }]);
  });

  it('une réponse enregistrée sans source n’en porte aucune', async () => {
    const harness = setup();

    await openConversation(harness);

    lastHasNoSources(harness);
  });

  it('pendant la réponse : ne garde que les sources citées, renumérotées dans l’ordre du texte', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(
      stream,
      start,
      sourcesEvent(recettes, blog, ville),
      delta('À Villefictive [3], '),
      delta('la pâte repose [1].'),
    );
    harness.timers.advance(SOURCES_FLUSH_MS);

    expect(shown(harness.store).at(-1)).toEqual([
      'assistant',
      'À Villefictive [1], la pâte repose [2].',
      'streaming',
    ]);
    expect(lastSources(harness)).toEqual([
      { ...ville, number: 1 },
      { ...recettes, number: 2 },
    ]);
  });

  it('sans événement « sources » : le texte arrive tel quel, sans source', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, delta('Un tableau [1] sans source.'));
    harness.timers.advance(DELTA_FLUSH_MS);

    expect(shown(harness.store).at(-1)?.[1]).toBe('Un tableau [1] sans source.');
    lastHasNoSources(harness);
  });

  it('des sources reçues mais aucune citée : pas de source affichée', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, sourcesEvent(recettes), delta('Rien de cité.'));
    harness.timers.advance(SOURCES_FLUSH_MS);

    expect(shown(harness.store).at(-1)?.[1]).toBe('Rien de cité.');
    lastHasNoSources(harness);
  });

  it('une liste qui grandit après le texte : la citation trouve sa source', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, sourcesEvent(recettes), delta('Voir [2].'));
    harness.timers.advance(SOURCES_FLUSH_MS);
    // Le `[2]` sans source est neutralisé : il reste du texte.
    expect(shown(harness.store).at(-1)?.[1]).toBe('Voir \\[2].');
    lastHasNoSources(harness);

    await push(stream, sourcesEvent(recettes, blog));
    harness.timers.advance(SOURCES_FLUSH_MS);

    expect(shown(harness.store).at(-1)?.[1]).toBe('Voir [1].');
    expect(lastSources(harness)).toEqual([{ ...blog, number: 1 }]);
  });

  it('renumérote au plus une fois par intervalle, pas à chaque regroupement des deltas', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, sourcesEvent(recettes));
    const lastText = () => shown(harness.store).at(-1)?.[1] ?? '';
    const changes: number[] = [];
    let previous = lastText();

    // Pendant une seconde, un delta toutes les 20 ms ; l'horloge avance de 10 ms en 10 ms.
    for (let time = 0; time < 1000; time += 10) {
      if (time % 20 === 0) await push(stream, delta(`[1] ${String(time)}; `));
      harness.timers.advance(10);
      const text = lastText();
      if (text !== previous) changes.push(time + 10);
      previous = text;
    }

    // Quelques fois par seconde au plus.
    expect(SOURCES_FLUSH_MS).toBeGreaterThanOrEqual(200);
    expect(changes.length).toBeGreaterThan(1);
    expect(changes.length).toBeLessThanOrEqual(Math.ceil(1000 / SOURCES_FLUSH_MS));
    const gaps = changes.slice(1).map((time, index) => time - (changes[index] ?? 0));
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(SOURCES_FLUSH_MS);
  });

  it('à « done » : le texte complet est renuméroté tout de suite, sans attendre l’intervalle', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, sourcesEvent(recettes, blog), delta('Voir [2]'));
    await push(stream, delta(' et [1].'), done);

    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Voir [1] et [2].', 'complete']);
    expect(lastSources(harness)).toEqual([
      { ...blog, number: 1 },
      { ...recettes, number: 2 },
    ]);
  });

  it('ne recrée pas le message quand ni le texte ni les sources ne changent', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, sourcesEvent(recettes), delta('Voir [1].'));
    harness.timers.advance(SOURCES_FLUSH_MS);
    const before = harness.store.getState().messages[keyOfLast(harness.store)];

    // La liste grandit, mais le texte ne cite toujours que la première source.
    await push(stream, sourcesEvent(recettes, blog));
    harness.timers.advance(SOURCES_FLUSH_MS);

    expect(harness.store.getState().messages[keyOfLast(harness.store)]).toBe(before);
  });

  it('garde le même tableau de sources quand seul le texte change : la pastille ne se rend pas à nouveau', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, sourcesEvent(recettes), delta('Voir [1]'));
    harness.timers.advance(SOURCES_FLUSH_MS);
    const before = lastSources(harness);

    await push(stream, delta(', encore.'));
    harness.timers.advance(SOURCES_FLUSH_MS);

    expect(shown(harness.store).at(-1)?.[1]).toBe('Voir [1], encore.');
    expect(lastSources(harness)).toBe(before);
  });

  it.each([
    [
      'une erreur du flux',
      (stream: FakeStream) => {
        stream.push({
          type: 'error',
          code: 'llm_error',
          message: 'Murphy a rencontré un problème. Réessaie.',
        });
      },
    ],
    [
      'un arrêt',
      (_stream: FakeStream, harness: Harness) => {
        harness.store.getState().stop();
      },
    ],
  ] as const)(
    '%s pendant l’intervalle : le texte final est renuméroté, avec ses sources',
    async (_name, end) => {
      const harness = setup();
      await openConversation(harness);
      const stream = await sendAndConnect(harness);
      await push(stream, start, sourcesEvent(recettes, blog), delta('Voir [2]'));
      // Un regroupement de 250 ms est en cours : rien n'est encore affiché.
      expect(shown(harness.store).at(-1)?.[1]).toBe('');

      end(stream, harness);
      await tick();

      expect(harness.store.getState().replying).toBe(false);
      expect(shown(harness.store).at(-1)?.[1]).toBe('Voir [1]');
      expect(lastSources(harness)).toEqual([{ ...blog, number: 1 }]);
    },
  );

  it('une reprise garde les anciennes sources jusqu’au premier texte, puis prend les nouvelles', async () => {
    const old = {
      ...message('assistant', 'Ancien [1].', 'interrupted'),
      sources: [{ ...ville, number: 1 }],
    };
    const harness = setupRetry(laterReads([message('user', 'Des crêpes ?'), old]));
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    await push(stream, start, sourcesEvent(recettes));
    harness.timers.advance(SOURCES_FLUSH_MS);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien [1].', 'retrying']);
    expect(lastSources(harness)).toEqual([{ ...ville, number: 1 }]);

    await push(stream, delta('Nouveau [1].'));
    harness.timers.advance(SOURCES_FLUSH_MS);

    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Nouveau [1].', 'streaming']);
    expect(lastSources(harness)).toEqual([recettes]);
  });

  it('une reprise sans source efface les anciennes', async () => {
    const old = {
      ...message('assistant', 'Ancien [1].', 'interrupted'),
      sources: [{ ...ville, number: 1 }],
    };
    const harness = setupRetry(laterReads([message('user', 'Des crêpes ?'), old]));
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    await push(stream, start, delta('Nouveau, sans source.'));
    harness.timers.advance(DELTA_FLUSH_MS);

    expect(shown(harness.store).at(-1)).toEqual([
      'assistant',
      'Nouveau, sans source.',
      'streaming',
    ]);
    lastHasNoSources(harness);
  });

  it('la relecture après une coupure montre les sources enregistrées par le serveur', async () => {
    const reads = laterReads();
    const harness = setup(reads.handler);
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, sourcesEvent(recettes, blog), delta('Voir [2]'));
    harness.timers.advance(SOURCES_FLUSH_MS);

    stream.close();
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
    const saved = {
      ...message('assistant', 'Voir [1]', 'interrupted'),
      sources: [{ ...blog, number: 1 }],
    };
    reads.answer(json({ messages: [...history, message('user', 'Et des gaufres ?'), saved] }));
    await tick();

    expect(harness.store.getState().messages[saved.id]).toMatchObject({
      content: 'Voir [1]',
      sources: [{ ...blog, number: 1 }],
    });
  });
});

describe('bulles d’outils', () => {
  async function push(stream: FakeStream, ...events: StreamEvent[]): Promise<void> {
    stream.push(...events);
    await tick();
  }

  /** The tool steps of the last message, `undefined` when it has none. */
  function lastActivity(harness: Harness) {
    return harness.store.getState().messages[keyOfLast(harness.store)]?.activity;
  }

  it('« tool-start » ajoute une bulle en cours à la réponse, avec son appel', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, toolStart(1, 'cherche « crêpes » sur internet'));

    expect(lastActivity(harness)).toEqual([
      { toolCallId: toolCallId(1), label: 'cherche « crêpes » sur internet', state: 'running' },
    ]);
  });

  it('« tool-result » la termine avec le libellé final, dans l’ordre des appels', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, toolStart(1), toolStart(2), toolResult(1));

    expect(lastActivity(harness)).toEqual([
      { toolCallId: toolCallId(1), label: 'a fait l’étape 1', state: 'done' },
      { toolCallId: toolCallId(2), label: 'fait l’étape 2', state: 'running' },
    ]);
  });

  it('garde le nom de l’outil, et passe la bulle en échec quand le résultat le dit', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(
      stream,
      start,
      toolStart(1, 'cherche « crêpes »', 'web_search'),
      toolStart(2, 'regarde l’heure', 'datetime'),
      toolResult(1, 'n’a pas pu chercher « crêpes »', { tool: 'web_search', state: 'failed' }),
      toolResult(2, 'a regardé l’heure', { tool: 'datetime', state: 'done' }),
    );

    expect(lastActivity(harness)).toEqual([
      {
        toolCallId: toolCallId(1),
        tool: 'web_search',
        label: 'n’a pas pu chercher « crêpes »',
        state: 'failed',
      },
      { toolCallId: toolCallId(2), tool: 'datetime', label: 'a regardé l’heure', state: 'done' },
    ]);
  });

  it('garde la ligne des arguments d’un outil d’un service, au départ puis au résultat (#480)', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    const tool = 'notes_de_test__notes_search';

    await push(
      stream,
      start,
      toolStart(1, 'utilise notes_search (Notes de test)', tool, 'query : vélo'),
    );
    expect(lastActivity(harness)).toEqual([
      {
        toolCallId: toolCallId(1),
        tool,
        label: 'utilise notes_search (Notes de test)',
        state: 'running',
        detail: 'query : vélo',
      },
    ]);

    await push(
      stream,
      toolResult(1, 'a utilisé notes_search · Notes de test', {
        tool,
        state: 'done',
        detail: 'query : vélo, tags : entretien',
      }),
    );
    expect(lastActivity(harness)).toEqual([
      {
        toolCallId: toolCallId(1),
        tool,
        label: 'a utilisé notes_search · Notes de test',
        state: 'done',
        detail: 'query : vélo, tags : entretien',
      },
    ]);
  });

  it('un résultat sans issue (serveur plus ancien) termine la bulle, sans changer son outil', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, toolStart(1, undefined, 'weather'), toolResult(1));

    expect(lastActivity(harness)).toEqual([
      { toolCallId: toolCallId(1), tool: 'weather', label: 'a fait l’étape 1', state: 'done' },
    ]);
  });

  it('garde la carte des listes portée par « tool-result » (#277)', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    const card = listCard('added', 'Courses', [{ text: 'Lait' }, { text: '6 œufs' }]);

    await push(
      stream,
      start,
      toolStart(1, 'ajoute des éléments à « Courses »', 'lists'),
      toolResult(1, 'a ajouté des éléments à « Courses »', {
        tool: 'lists',
        state: 'done',
        list: card,
      }),
    );

    expect(lastActivity(harness)).toEqual([
      {
        toolCallId: toolCallId(1),
        tool: 'lists',
        label: 'a ajouté des éléments à « Courses »',
        state: 'done',
        list: card,
      },
    ]);
  });

  it('ignore un résultat inconnu, un résultat en double et un départ en double', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, toolStart(1), toolResult(1));
    const before = lastActivity(harness);

    await push(stream, toolResult(9), toolResult(1, 'autre libellé'), toolStart(1, 'encore'));

    expect(lastActivity(harness)).toBe(before);
    expect(lastActivity(harness)).toEqual([
      { toolCallId: toolCallId(1), label: 'a fait l’étape 1', state: 'done' },
    ]);
  });

  it('une réponse sans outil n’a pas de bulle', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, delta('Bonjour'), done);

    expect(harness.store.getState().messages[keyOfLast(harness.store)]).not.toHaveProperty(
      'activity',
    );
  });

  it.each([
    [
      '« done »',
      (stream: FakeStream) => {
        stream.push(done);
      },
    ],
    [
      'une erreur du flux',
      (stream: FakeStream) => {
        stream.push(llmError);
      },
    ],
    [
      'une coupure',
      (stream: FakeStream) => {
        stream.close();
      },
    ],
    [
      'un arrêt',
      (_stream: FakeStream, harness: Harness) => {
        harness.store.getState().stop();
      },
    ],
  ] as const)(
    'à la fin du flux par %s, une bulle encore en cours devient interrompue',
    async (_case, end) => {
      // La relecture qui suit une coupure reste sans réponse : les bulles sont celles du flux.
      const harness = setup(laterReads().handler);
      await openConversation(harness);
      const stream = await sendAndConnect(harness);
      await push(stream, start, toolStart(1), toolResult(1), toolStart(2));

      end(stream, harness);
      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });

      expect(lastActivity(harness)).toEqual([
        { toolCallId: toolCallId(1), label: 'a fait l’étape 1', state: 'done' },
        { toolCallId: toolCallId(2), label: 'fait l’étape 2', state: 'cancelled' },
      ]);
    },
  );

  it('relit les bulles enregistrées par le serveur, telles quelles', async () => {
    const activity = [
      { tool: 'web_search', label: 'a cherché « crêpes » sur internet', state: 'done' },
      { tool: 'read_page', label: 'n’a pas pu lire la page', state: 'failed' },
      // Enregistrée avant que le serveur garde le nom de l'outil.
      { label: 'lit la page', state: 'cancelled' },
    ] as const;
    const saved = { ...message('assistant', 'Voici.'), activity };
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [message('user', 'Des crêpes ?'), saved] })
        : undefined,
    );

    await openConversation(harness);

    expect(harness.store.getState().messages[saved.id]?.activity).toEqual(activity);
  });

  it('un message relu sans bulle, ou avec une liste vide, n’en porte aucune', async () => {
    const empty = { ...message('assistant', 'Voici.'), activity: [] };
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [message('user', 'Des crêpes ?'), empty] })
        : undefined,
    );

    await openConversation(harness);

    expect(harness.store.getState().messages[empty.id]).not.toHaveProperty('activity');
  });

  describe('reprise', () => {
    const oldActivity = [{ label: 'a cherché « crêpes » sur internet', state: 'done' as const }];
    const old = { ...message('assistant', 'Ancien texte', 'interrupted'), activity: oldActivity };
    const oldHistory = [message('user', 'Une recette de crêpes ?'), old];

    it('garde les anciennes bulles jusqu’au premier « tool-start », puis les remplace', async () => {
      const harness = setupRetry(laterReads(oldHistory));
      await openConversation(harness);
      const stream = await retryAndConnect(harness);

      await push(stream, start);
      expect(lastActivity(harness)).toEqual(oldActivity);

      await push(stream, toolStart(1));
      expect(lastActivity(harness)).toEqual([
        { toolCallId: toolCallId(1), label: 'fait l’étape 1', state: 'running' },
      ]);
      // L'ancien texte reste jusqu'au premier texte visible.
      expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'retrying']);
    });

    it('sans outil, le premier texte visible retire les anciennes bulles', async () => {
      const harness = setupRetry(laterReads(oldHistory));
      await openConversation(harness);
      const stream = await retryAndConnect(harness);

      await push(stream, start, delta('Nouveau'));
      harness.timers.advance(DELTA_FLUSH_MS);

      expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Nouveau', 'streaming']);
      expect(harness.store.getState().messages[keyOfLast(harness.store)]).not.toHaveProperty(
        'activity',
      );
    });

    it('le premier texte visible garde les bulles de la reprise', async () => {
      const harness = setupRetry(laterReads(oldHistory));
      await openConversation(harness);
      const stream = await retryAndConnect(harness);

      await push(stream, start, toolStart(1), toolResult(1), delta('Nouveau'));
      harness.timers.advance(DELTA_FLUSH_MS);

      expect(lastActivity(harness)).toEqual([
        { toolCallId: toolCallId(1), label: 'a fait l’étape 1', state: 'done' },
      ]);
    });

    it('une reprise qui échoue sans rien de nouveau garde les anciennes bulles', async () => {
      const reads = laterReads(oldHistory);
      const harness = setupRetry(reads);
      await openConversation(harness);
      const stream = await retryAndConnect(harness);

      await push(stream, start, llmError);
      await waitFor(() => {
        expect(reads.reads()).toBe(2);
      });

      expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
      expect(lastActivity(harness)).toEqual(oldActivity);
    });

    it('arrêtée après un outil mais avant tout texte, elle remet les anciennes bulles, comme le serveur', async () => {
      const harness = setupRetry(laterReads(oldHistory));
      await openConversation(harness);
      const stream = await retryAndConnect(harness);
      await push(stream, start, toolStart(1));
      expect(lastActivity(harness)).toHaveLength(1);
      expect(lastActivity(harness)?.[0]).toMatchObject({ state: 'running' });

      harness.store.getState().stop();
      await waitFor(() => {
        expect(harness.store.getState().replying).toBe(false);
      });

      expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ancien texte', 'interrupted']);
      expect(lastActivity(harness)).toEqual(oldActivity);
    });

    it('une ancienne bulle restée « en cours » est marquée interrompue dès le début de la reprise', async () => {
      const stale = {
        ...message('assistant', 'Ancien texte', 'interrupted'),
        activity: [
          { label: 'a cherché « crêpes »', state: 'done' as const },
          { label: 'lit la page', state: 'running' as const },
        ],
      };
      const harness = setupRetry(laterReads([message('user', 'Des crêpes ?'), stale]));
      await openConversation(harness);

      expect(harness.store.getState().retry()).toBe(true);

      expect(lastActivity(harness)).toEqual([
        { label: 'a cherché « crêpes »', state: 'done' },
        { label: 'lit la page', state: 'cancelled' },
      ]);
    });
  });

  describe('borne du nombre de bulles', () => {
    it('ignore les « tool-start » au-delà de MAX_TOOL_CALLS_PER_REPLY', async () => {
      const harness = setup();
      await openConversation(harness);
      const stream = await sendAndConnect(harness);

      await push(
        stream,
        start,
        ...Array.from({ length: MAX_TOOL_CALLS_PER_REPLY + 1 }, (_, index) => toolStart(index + 1)),
      );

      expect(MAX_TOOL_CALLS_PER_REPLY).toBe(50);
      expect(lastActivity(harness)).toHaveLength(MAX_TOOL_CALLS_PER_REPLY);
      expect(lastActivity(harness)?.at(-1)?.toolCallId).toBe(toolCallId(MAX_TOOL_CALLS_PER_REPLY));
    });
  });
});

describe('ligne mémoire', () => {
  const FACT = '3f1c2b4a-5d6e-4f70-8a9b-000000000001';
  const NEW_FACT = '3f1c2b4a-5d6e-4f70-8a9b-000000000002';
  const remembered = {
    id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000001',
    kind: 'saved' as const,
    factId: FACT,
    text: 'Habite à Annecy',
    undone: false,
  };
  const madeRoom = {
    id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000002',
    kind: 'forgotten' as const,
    factId: FACT,
    text: 'Lit surtout le soir',
    undone: false,
    reason: 'make_room' as const,
    replacedBy: NEW_FACT,
  };
  const savedInstead = {
    id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000003',
    kind: 'saved' as const,
    factId: NEW_FACT,
    text: 'Joue au tennis le jeudi',
    undone: false,
  };

  function lastMemory(harness: Harness) {
    return harness.store.getState().messages[keyOfLast(harness.store)]?.memory;
  }

  async function push(stream: FakeStream, ...events: StreamEvent[]): Promise<void> {
    stream.push(...events);
    await tick();
  }

  /** A conversation whose last reply holds these events, as the server gives them back. */
  async function openWithMemory(...memory: object[]): Promise<Harness> {
    const reply = { ...message('assistant', 'C’est noté.'), memory };
    const harness = setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [message('user', 'J’habite à Annecy.'), reply] })
        : undefined,
    );
    await openConversation(harness);
    return harness;
  }

  it('relit les événements enregistrés avec une réponse', async () => {
    const harness = await openWithMemory(remembered, { ...remembered, kind: 'merged' });

    // Un genre inconnu est ignoré, les autres gardés.
    expect(lastMemory(harness)).toEqual([remembered]);
  });

  it('une réponse sans événement n’en porte aucun', async () => {
    const harness = setup();

    await openConversation(harness);

    expect(harness.store.getState().messages[keyOfLast(harness.store)]).not.toHaveProperty(
      'memory',
    );
  });

  it('reçoit chaque événement en direct, sans attendre la fin de la réponse', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, { type: 'memory', event: madeRoom });
    expect(lastMemory(harness)).toEqual([madeRoom]);

    await push(stream, { type: 'memory', event: savedInstead }, delta('Noté.'), done);
    expect(lastMemory(harness)).toEqual([madeRoom, savedInstead]);
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Noté.', 'complete']);
  });

  it('un événement reçu deux fois n’est montré qu’une fois', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, { type: 'memory', event: remembered });
    await push(stream, { type: 'memory', event: { ...remembered, text: 'Habite à Lyon' } });

    expect(lastMemory(harness)).toEqual([{ ...remembered, text: 'Habite à Lyon' }]);
  });

  it('une reprise garde les événements de la réponse, comme le serveur, et y ajoute les siens', async () => {
    const old = { ...message('assistant', 'Ancien texte', 'interrupted'), memory: [remembered] };
    const harness = setupRetry(laterReads([message('user', 'J’habite à Annecy.'), old]));
    await openConversation(harness);
    const stream = await retryAndConnect(harness);

    await push(stream, start, delta('Nouveau'), { type: 'memory', event: savedInstead });
    harness.timers.advance(DELTA_FLUSH_MS);

    expect(lastMemory(harness)).toEqual([remembered, savedInstead]);
  });

  it('montre les événements qu’une annulation a changés, partout où ils sont', async () => {
    const harness = await openWithMemory(remembered, madeRoom, savedInstead);

    harness.store.getState().applyMemoryEvents([
      { ...madeRoom, undone: true },
      { ...savedInstead, undone: true },
    ]);

    expect(lastMemory(harness)).toEqual([
      remembered,
      { ...madeRoom, undone: true },
      { ...savedInstead, undone: true },
    ]);
  });

  it('un fait corrigé : toutes ses lignes en gardent la trace, plus aucune n’est annulable', async () => {
    // « retenu : A », puis « mis à jour : B » du même fait : corrigé en C, ni l'une ni l'autre ne
    // doit proposer une annulation que le serveur refusera (le fait a changé).
    const update = {
      id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000009',
      kind: 'updated' as const,
      factId: FACT,
      text: 'Habite à Grenoble',
      previous: 'Habite à Annecy',
      undone: false,
    };
    const harness = await openWithMemory(remembered, update, savedInstead);

    harness.store.getState().markMemoryCorrected(FACT, { text: 'Habite à Lyon', origin: 'said' });

    const trace = { kind: 'corrected', text: 'Habite à Lyon', origin: 'said' };
    expect(lastMemory(harness)).toEqual([
      { ...remembered, trace },
      { ...update, trace },
      savedInstead,
    ]);
  });

  it('un fait supprimé : ses lignes en gardent la trace, celle de l’oubli fait pour lui disparaît', async () => {
    const harness = await openWithMemory(remembered, madeRoom, savedInstead);

    harness.store.getState().markMemoryDeleted(NEW_FACT, 'Joue au tennis le samedi');

    // Comme le serveur, qui supprime aussi l'événement qui a oublié un fait pour lui faire de la place.
    expect(lastMemory(harness)).toEqual([
      remembered,
      { ...savedInstead, trace: { kind: 'deleted', text: 'Joue au tennis le samedi' } },
    ]);
  });

  it('une réponse dont toutes les lignes sont parties n’en porte plus', async () => {
    const harness = await openWithMemory(madeRoom);

    harness.store.getState().markMemoryDeleted(NEW_FACT, 'Joue au tennis le jeudi');

    expect(harness.store.getState().messages[keyOfLast(harness.store)]).not.toHaveProperty(
      'memory',
    );
  });

  it('ne touche à aucun message quand rien ne correspond', async () => {
    const harness = await openWithMemory(remembered);
    const before = harness.store.getState().messages;

    harness.store.getState().applyMemoryEvents([{ ...savedInstead, undone: true }]);
    harness.store.getState().markMemoryCorrected(NEW_FACT, { text: 'X', origin: 'said' });
    harness.store.getState().markMemoryDeleted(NEW_FACT, 'X');

    expect(harness.store.getState().messages).toBe(before);
  });

  it('la relecture remplace les traces par ce que le serveur garde', async () => {
    const reads = laterReads([
      message('user', 'J’habite à Annecy.'),
      { ...message('assistant', 'Noté.'), memory: [remembered] },
    ]);
    const harness = setup(reads.handler);
    await openConversation(harness);
    harness.store.getState().markMemoryDeleted(FACT, 'Habite à Annecy');
    expect(lastMemory(harness)?.[0]?.trace).toEqual({ kind: 'deleted', text: 'Habite à Annecy' });

    const reload = harness.store.getState().reload();
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
    reads.answer(
      json({ messages: [message('user', 'J’habite à Annecy.'), message('assistant', 'Noté.')] }),
    );
    await reload;

    expect(harness.store.getState().messages[keyOfLast(harness.store)]).not.toHaveProperty(
      'memory',
    );
  });
});

describe('carte d’action', () => {
  const pending = issueAction();
  const running = issueAction({ state: 'running' });
  const created = createdIssue();

  function lastActions(harness: Harness) {
    return harness.store.getState().messages[keyOfLast(harness.store)]?.actions;
  }

  async function push(stream: FakeStream, ...events: StreamEvent[]): Promise<void> {
    stream.push(...events);
    await tick();
  }

  const asked = message('user', 'Il y a un bug.');
  const proposal = message('assistant', 'Je te propose cette issue.');

  /** The conversation, whose last reply holds these actions, as the server gives them back. */
  function withActions(actions: unknown): Message[] {
    return [asked, { ...proposal, actions } as Message];
  }

  /** A store whose conversation holds `answer()`'s messages at each read. */
  function setupWith(answer: () => Response | Promise<Response>): Harness {
    return setup((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH ? answer() : undefined,
    );
  }

  it('relit l’action enregistrée avec une réponse, et ignore celle d’un état inconnu', async () => {
    const harness = setupWith(() =>
      json({ messages: withActions([{ ...pending, state: 'scheduled' }, pending]) }),
    );

    await openConversation(harness);

    expect(lastActions(harness)).toEqual([pending]);
  });

  it('une réponse sans action n’en porte aucune', async () => {
    const harness = setup();

    await openConversation(harness);

    expect(harness.store.getState().messages[keyOfLast(harness.store)]).not.toHaveProperty(
      'actions',
    );
  });

  it('reçoit la proposition en direct, puis la décision prise pendant la réponse', async () => {
    const harness = setup();
    await openConversation(harness);
    const stream = await sendAndConnect(harness);

    await push(stream, start, { type: 'action-proposed', action: pending });
    expect(lastActions(harness)).toEqual([pending]);

    await push(stream, { type: 'action-decided', action: running });
    expect(lastActions(harness)).toEqual([running]);
    await push(stream, { type: 'action-decided', action: created }, delta('Voilà.'), done);
    expect(lastActions(harness)).toEqual([created]);
  });

  describe('action en cours relue jusqu’à sa fin', () => {
    function reads(harness: Harness): number {
      return countRequests(harness, 'GET', MESSAGES_PATH);
    }

    /** Lets the clock run one interval, and the read it starts end. */
    async function nextPoll(harness: Harness): Promise<void> {
      harness.timers.advance(ACTION_POLL_MS);
      await tick();
      await tick();
    }

    it('relit à intervalle tant qu’elle est en cours, et s’arrête à sa fin', async () => {
      let actions: unknown = [running];
      const harness = setupWith(() => json({ messages: withActions(actions) }));
      await openConversation(harness);
      expect(reads(harness)).toBe(1);

      harness.timers.advance(ACTION_POLL_MS - 1);
      await tick();
      expect(reads(harness)).toBe(1);
      await nextPoll(harness);
      expect(reads(harness)).toBe(2);
      expect(ACTION_POLL_MS).toBeGreaterThanOrEqual(2000);
      expect(ACTION_POLL_MS).toBeLessThanOrEqual(3000);

      actions = [created];
      await nextPoll(harness);
      expect(reads(harness)).toBe(3);
      expect(lastActions(harness)).toEqual([created]);
      await nextPoll(harness);
      expect(reads(harness)).toBe(3);
      expect(harness.timers.pending()).toBe(0);
    });

    it('ne relit rien sans action en cours', async () => {
      const harness = setupWith(() => json({ messages: withActions([pending]) }));
      await openConversation(harness);

      await nextPoll(harness);

      expect(reads(harness)).toBe(1);
    });

    it('attend la fin du flux, qui porte lui-même les décisions', async () => {
      let actions: unknown = [pending];
      const harness = setupWith(() => json({ messages: withActions(actions) }));
      await openConversation(harness);
      const stream = await sendAndConnect(harness);
      await push(stream, start, { type: 'action-proposed', action: pending });
      await push(stream, { type: 'action-decided', action: running });

      await nextPoll(harness);
      expect(reads(harness)).toBe(1);

      actions = [running];
      await push(stream, delta('Voilà.'), done);
      await nextPoll(harness);
      expect(reads(harness)).toBe(2);
    });

    it('ne relit rien pendant une réponse, et reprend à sa fin si l’action tourne encore', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);
      // One read left before the cap.
      for (let poll = 0; poll < MAX_ACTION_POLLS - 1; poll += 1) await nextPoll(harness);
      const before = reads(harness);

      const stream = await sendAndConnect(harness);
      await push(stream, start);
      // The planned read is called off: no interval passes for nothing during the stream.
      for (let poll = 0; poll < 3; poll += 1) await nextPoll(harness);
      expect(reads(harness)).toBe(before);

      await push(stream, delta('Voilà.'), done);
      expect(reads(harness)).toBe(before);
      await nextPoll(harness);
      expect(reads(harness)).toBe(before + 1);
    });

    it('la fin d’une réponse remet le compte à zéro : l’action toujours en cours est relue', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);
      for (let poll = 0; poll < MAX_ACTION_POLLS + 1; poll += 1) await nextPoll(harness);
      expect(reads(harness)).toBe(1 + MAX_ACTION_POLLS);
      expect(harness.timers.pending()).toBe(0);

      const stream = await sendAndConnect(harness);
      await push(stream, start, delta('Voilà.'), done);
      await nextPoll(harness);

      expect(reads(harness)).toBe(2 + MAX_ACTION_POLLS);
    });

    it('s’arrête quand on quitte la discussion', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);

      await harness.store.getState().open(OTHER_CONVERSATION_ID);
      await nextPoll(harness);

      expect(reads(harness)).toBe(1);
      const otherPath = `/conversations/${OTHER_CONVERSATION_ID}/messages`;
      expect(countRequests(harness, 'GET', otherPath)).toBe(1);
      expect(harness.timers.pending()).toBe(0);
    });

    it('s’arrête en arrière-plan, et repart au premier plan', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);

      harness.store.getState().pauseActionWatch('background');
      await nextPoll(harness);
      expect(reads(harness)).toBe(1);

      harness.store.getState().resumeActionWatch('background');
      await nextPoll(harness);
      expect(reads(harness)).toBe(2);
    });

    it('s’arrête hors de l’écran de la discussion, et repart à zéro en y revenant', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);
      for (let poll = 0; poll < MAX_ACTION_POLLS; poll += 1) await nextPoll(harness);
      expect(reads(harness)).toBe(1 + MAX_ACTION_POLLS);

      harness.store.getState().pauseActionWatch('screen');
      expect(harness.timers.pending()).toBe(0);
      await nextPoll(harness);
      expect(reads(harness)).toBe(1 + MAX_ACTION_POLLS);

      // Back on the conversation: the count starts again.
      harness.store.getState().resumeActionWatch('screen');
      await nextPoll(harness);
      await nextPoll(harness);
      expect(reads(harness)).toBe(3 + MAX_ACTION_POLLS);
    });

    it('hors de l’écran et en arrière-plan : repart seulement quand les deux sont finis', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);

      harness.store.getState().pauseActionWatch('screen');
      harness.store.getState().pauseActionWatch('background');
      harness.store.getState().resumeActionWatch('background');
      await nextPoll(harness);
      expect(reads(harness)).toBe(1);

      harness.store.getState().resumeActionWatch('screen');
      await nextPoll(harness);
      expect(reads(harness)).toBe(2);
    });

    it('rouvrir la discussion affichée remet le compte à zéro et relit', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);
      for (let poll = 0; poll < MAX_ACTION_POLLS + 1; poll += 1) await nextPoll(harness);
      expect(reads(harness)).toBe(1 + MAX_ACTION_POLLS);
      expect(harness.timers.pending()).toBe(0);

      await harness.store.getState().open(CONVERSATION_ID);
      expect(reads(harness)).toBe(2 + MAX_ACTION_POLLS);
      await nextPoll(harness);
      expect(reads(harness)).toBe(3 + MAX_ACTION_POLLS);
    });

    it('rouvrir la discussion pendant une réponse remet aussi le compte à zéro', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);
      for (let poll = 0; poll < MAX_ACTION_POLLS; poll += 1) await nextPoll(harness);
      const stream = await sendAndConnect(harness);
      await push(stream, start);

      await harness.store.getState().open(CONVERSATION_ID);
      const before = reads(harness);
      await push(stream, delta('Voilà.'), done);
      // The polls again at the end of the stream, from zero: past the old cap.
      await nextPoll(harness);
      await nextPoll(harness);
      expect(reads(harness)).toBe(before + 2);
    });

    it('s’arrête après un plafond, puis repart au retour au premier plan', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);

      for (let poll = 0; poll < MAX_ACTION_POLLS + 2; poll += 1) await nextPoll(harness);
      expect(reads(harness)).toBe(1 + MAX_ACTION_POLLS);
      expect(harness.timers.pending()).toBe(0);

      harness.store.getState().resumeActionWatch('background');
      await nextPoll(harness);
      expect(reads(harness)).toBe(2 + MAX_ACTION_POLLS);
    });

    it('continue après une relecture qui échoue, dans la limite du plafond', async () => {
      let answer: () => Response | Promise<Response> = () =>
        json({ messages: withActions([running]) });
      const harness = setupWith(() => answer());
      await openConversation(harness);

      answer = OFFLINE_ERROR;
      await nextPoll(harness);
      answer = () => json({ messages: withActions([created]) });
      await nextPoll(harness);

      expect(reads(harness)).toBe(3);
      expect(lastActions(harness)).toEqual([created]);
    });
  });

  describe('décision en cours d’envoi', () => {
    it('une seule à la fois par action, gardée par le store, pas par la carte', async () => {
      const harness = setupWith(() => json({ messages: withActions([pending]) }));
      await openConversation(harness);

      expect(harness.store.getState().startSending(ACTION_ID, 'confirm')).toBe(true);
      expect(harness.store.getState().startSending(ACTION_ID, 'cancel')).toBe(false);
      expect(harness.store.getState().sendingActions).toEqual({ [ACTION_ID]: 'confirm' });

      // A read builds the messages anew: the decision under way stays.
      await harness.store.getState().reload();
      expect(harness.store.getState().sendingActions).toEqual({ [ACTION_ID]: 'confirm' });

      harness.store.getState().endSending(ACTION_ID);
      expect(harness.store.getState().sendingActions).toEqual({});
      expect(harness.store.getState().startSending(ACTION_ID, 'cancel')).toBe(true);
    });
  });

  describe('états qui ne reculent jamais', () => {
    const failed = issueAction({ state: 'failed' });
    const cancelled = issueAction({ state: 'cancelled' });
    const edited = issueAction({ args: { ...pending.args, title: 'fix: autre' } });

    it('en direct, une décision arrivée dans le désordre ne fait pas reculer la carte', async () => {
      const harness = setup();
      await openConversation(harness);
      const stream = await sendAndConnect(harness);

      await push(stream, start, { type: 'action-decided', action: running });
      await push(stream, { type: 'action-proposed', action: pending });
      expect(lastActions(harness)).toEqual([running]);

      await push(stream, { type: 'action-decided', action: failed });
      await push(stream, { type: 'action-decided', action: running });
      // Failed, then running again: the retry.
      expect(lastActions(harness)).toEqual([running]);

      await push(stream, { type: 'action-decided', action: created });
      await push(stream, { type: 'action-decided', action: running });
      await push(stream, { type: 'action-decided', action: failed });
      expect(lastActions(harness)).toEqual([created]);
    });

    it('une action décidée ne change plus, ni annulée en faite, ni l’inverse', async () => {
      const harness = setupWith(() => json({ messages: withActions([pending]) }));
      await openConversation(harness);

      harness.store.getState().applyAction(cancelled);
      harness.store.getState().applyAction(created);
      harness.store.getState().applyAction(pending);

      expect(lastActions(harness)).toEqual([cancelled]);
    });

    it('une action en attente se modifie, une en échec repart, et « Revoir » la remet en attente', async () => {
      const harness = setupWith(() => json({ messages: withActions([pending]) }));
      await openConversation(harness);

      harness.store.getState().applyAction(edited);
      expect(lastActions(harness)).toEqual([edited]);
      harness.store.getState().applyAction(failed);
      harness.store.getState().applyAction(running);
      expect(lastActions(harness)).toEqual([running]);
      // « Revoir » : seule la réponse de la relecture répond `pending` pour une action en échec,
      // et elle est fraîche (les relectures tardives sont écartées par leur numéro, avant).
      harness.store.getState().applyAction(failed);
      harness.store.getState().applyAction(pending);
      expect(lastActions(harness)).toEqual([pending]);
      // Une carte décidée ne revient jamais en attente.
      harness.store.getState().applyAction(cancelled);
      harness.store.getState().applyAction(pending);
      expect(lastActions(harness)).toEqual([cancelled]);
    });

    it('une relecture partie avant la réponse d’un réessai ne la fait pas reculer', async () => {
      const reads = laterReads(withActions([running]));
      const harness = setup(reads.handler);
      await openConversation(harness);

      const old = harness.store.getState().refreshActions();
      await waitFor(() => {
        expect(reads.reads()).toBe(2);
      });
      // The answer of the retry: not confirmed.
      harness.store.getState().applyAction(failed);
      reads.answer(json({ messages: withActions([running]) }));
      await old;
      expect(lastActions(harness)).toEqual([failed]);

      // A read of all the messages, gone before the answer too.
      const oldReload = harness.store.getState().reload();
      await waitFor(() => {
        expect(reads.reads()).toBe(3);
      });
      harness.store.getState().applyAction(failed);
      reads.answer(json({ messages: withActions([running]) }));
      await oldReload;
      expect(lastActions(harness)).toEqual([failed]);

      // A read gone after it is taken: a new retry runs.
      const fresh = harness.store.getState().refreshActions();
      await waitFor(() => {
        expect(reads.reads()).toBe(4);
      });
      reads.answer(json({ messages: withActions([running]) }));
      await fresh;
      expect(lastActions(harness)).toEqual([running]);
    });

    it('une relecture partie avant la dernière relecture montrée ne compte pas', async () => {
      const reads = laterReads(withActions([running]));
      const harness = setup(reads.handler);
      await openConversation(harness);

      const older = harness.store.getState().refreshActions();
      const newer = harness.store.getState().refreshActions();
      await waitFor(() => {
        expect(reads.reads()).toBe(3);
      });
      reads.answer(json({ messages: withActions([failed]) }), 'last');
      await newer;
      reads.answer(json({ messages: withActions([running]) }));
      await older;

      expect(lastActions(harness)).toEqual([failed]);
    });

    it('une décision sur une carte n’empêche pas une relecture de montrer l’autre', async () => {
      const other = issueAction({ id: toolCallId(7) });
      const otherRunning = { ...other, state: 'running' as const };
      const askedAgain = message('user', 'Et une idée.');
      const proposedAgain = message('assistant', 'Celle-ci aussi.');
      const both = (first: Action, second: Action) =>
        [
          asked,
          { ...proposal, actions: [first] },
          askedAgain,
          { ...proposedAgain, actions: [second] },
        ] as Message[];
      const reads = laterReads(both(running, other));
      const harness = setup(reads.handler);
      await openConversation(harness);

      const read = harness.store.getState().refreshActions();
      await waitFor(() => {
        expect(reads.reads()).toBe(2);
      });
      // The answer of a decision on the other card, while the read is under way.
      harness.store.getState().applyAction(otherRunning);
      reads.answer(json({ messages: both(created, other) }));
      await read;

      expect(harness.store.getState().shownAction(ACTION_ID)?.state).toBe('done');
      expect(harness.store.getState().shownAction(other.id)?.state).toBe('running');
    });

    it('rend une action montrée, telle qu’elle est montrée', async () => {
      const harness = setupWith(() => json({ messages: withActions([running]) }));
      await openConversation(harness);

      expect(harness.store.getState().shownAction(ACTION_ID)).toEqual(running);
      expect(harness.store.getState().shownAction(toolCallId(9))).toBeUndefined();
    });

    it('une relecture en retard ne fait pas reculer la carte', async () => {
      let actions: unknown = [pending];
      const harness = setupWith(() => json({ messages: withActions(actions) }));
      await openConversation(harness);
      harness.store.getState().applyAction(created);

      await harness.store.getState().refreshActions();
      expect(lastActions(harness)).toEqual([created]);

      await harness.store.getState().reload();
      expect(lastActions(harness)).toEqual([created]);

      actions = [running];
      await harness.store.getState().refreshActions();
      expect(lastActions(harness)).toEqual([created]);
    });
  });

  it('montre l’action que le serveur rend après une décision ou une modification', async () => {
    const harness = setupWith(() => json({ messages: withActions([pending]) }));
    await openConversation(harness);

    harness.store.getState().applyAction(created);

    expect(lastActions(harness)).toEqual([created]);
  });

  it('ne touche à aucun message quand l’action n’y est pas', async () => {
    const harness = setupWith(() => json({ messages: withActions([pending]) }));
    await openConversation(harness);
    const before = harness.store.getState().messages;

    harness.store.getState().applyAction({ ...created, id: toolCallId(9) });

    expect(harness.store.getState().messages).toBe(before);
  });

  it('relit l’état des actions sans toucher au reste', async () => {
    let actions: unknown = [pending];
    const harness = setupWith(() => json({ messages: withActions(actions) }));
    await openConversation(harness);
    const before = shown(harness.store);

    actions = [created];
    await harness.store.getState().refreshActions();

    expect(lastActions(harness)).toEqual([created]);
    expect(shown(harness.store)).toEqual(before);
  });

  it('une relecture demandée pendant une réponse est faite à sa fin', async () => {
    let actions: unknown = [pending];
    const harness = setupWith(() => json({ messages: withActions(actions) }));
    await openConversation(harness);
    const proposing = keyOfLast(harness.store);
    const stream = await sendAndConnect(harness);
    await push(stream, start, delta('En cours'));
    const readsBefore = countRequests(harness, 'GET', MESSAGES_PATH);

    // A refusal on the card of an older reply, while this one is written.
    await expect(harness.store.getState().refreshActions()).resolves.toBe('later');
    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(readsBefore);

    actions = [running];
    await push(stream, done);
    await waitFor(() => {
      expect(harness.store.getState().messages[proposing]?.actions).toEqual([running]);
    });
    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(readsBefore + 1);
  });

  it('ce qui attend la relecture de fin de réponse est appelé une fois l’action relue (#371)', async () => {
    let actions: unknown = [pending];
    const harness = setupWith(() => json({ messages: withActions(actions) }));
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, delta('En cours'));
    const seen: (string | undefined)[] = [];
    const afterRead = jest.fn(() => {
      seen.push(harness.store.getState().shownAction(created.id)?.state);
    });

    await expect(harness.store.getState().refreshActions(afterRead)).resolves.toBe('later');
    expect(afterRead).not.toHaveBeenCalled();

    actions = [created];
    await push(stream, done);
    await waitFor(() => {
      expect(afterRead).toHaveBeenCalledTimes(1);
    });
    expect(seen).toEqual(['done']);
  });

  it('ce qui attend la relecture de fin de réponse n’est pas appelé pour une conversation quittée (#371)', async () => {
    const harness = setupWith(() => json({ messages: withActions([pending]) }));
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, delta('En cours'));
    const afterRead = jest.fn();
    await harness.store.getState().refreshActions(afterRead);

    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    await harness.store.getState().refreshActions();

    expect(afterRead).not.toHaveBeenCalled();
  });

  it('une relecture de fin de réponse en panne garde ce qui l’attend pour la suivante qui réussit (#371)', async () => {
    let actions: unknown = [pending];
    let answer: () => Response | Promise<Response> = () => json({ messages: withActions(actions) });
    const harness = setupWith(() => answer());
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, delta('En cours'));
    const seen: (string | undefined)[] = [];
    const afterRead = jest.fn(() => {
      seen.push(harness.store.getState().shownAction(created.id)?.state);
    });

    await expect(harness.store.getState().refreshActions(afterRead)).resolves.toBe('later');

    // The reply ends while the server cannot be reached: the follow-up is kept, not consumed.
    answer = OFFLINE_ERROR;
    await push(stream, done);
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(afterRead).not.toHaveBeenCalled();

    // The next read that succeeds does what was kept, on the actions it just read.
    actions = [created];
    answer = () => json({ messages: withActions(actions) });
    await harness.store.getState().refreshActions();
    expect(afterRead).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['done']);
  });

  it('une confirmation ratée pendant une réponse reste marquée tant que la discussion est ouverte (#371)', async () => {
    const harness = setupWith(() => json({ messages: withActions([pending]) }));
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, delta('En cours'));
    const client: ActionClient = {
      editAction: () => Promise.reject(new TypeError('Network request failed')),
      decideAction: () => Promise.reject(new TypeError('Network request failed')),
    };
    const handlers = createActionCardHandlers(client, () => harness.store.getState());

    await expect(handlers.confirm(created.id)).resolves.toMatchObject({ readLater: true });

    expect(harness.store.getState().confirmedDuringReply.take(created.id)).toBe(true);
  });

  it('quitter la discussion jette la marque d’une confirmation ratée pendant la réponse (#371)', async () => {
    const harness = setupWith(() => json({ messages: withActions([pending]) }));
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, delta('En cours'));
    const client: ActionClient = {
      editAction: () => Promise.reject(new TypeError('Network request failed')),
      decideAction: () => Promise.reject(new TypeError('Network request failed')),
    };
    const handlers = createActionCardHandlers(client, () => harness.store.getState());
    await handlers.confirm(created.id);

    // Left before the reply's end: the mark goes with the follow-ups it waited for.
    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(harness.store.getState().confirmedDuringReply.take(created.id)).toBe(false);
  });

  it('pendant une réponse, ne relit rien : la carte proposée par le flux reste', async () => {
    // The server holds the reply without its action yet: a read would take the card away.
    const harness = setupWith(() => json({ messages: [asked, { ...proposal, id: ASSISTANT_ID }] }));
    await openConversation(harness);
    const stream = await sendAndConnect(harness);
    await push(stream, start, { type: 'action-proposed', action: pending }, delta('En cours'));
    const readsBefore = countRequests(harness, 'GET', MESSAGES_PATH);

    await harness.store.getState().refreshActions();

    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(readsBefore);
    expect(lastActions(harness)).toEqual([pending]);
    expect(harness.store.getState().replying).toBe(true);
  });

  it('retire une action que le serveur n’a plus, et garde tout si la relecture échoue', async () => {
    let answer: () => Response | Promise<Response> = () =>
      json({ messages: withActions([pending]) });
    const harness = setupWith(() => answer());
    await openConversation(harness);

    answer = OFFLINE_ERROR;
    await harness.store.getState().refreshActions();
    expect(lastActions(harness)).toEqual([pending]);
    expect(harness.store.getState().error).toBeNull();

    answer = () => json({ messages: withActions(undefined) });
    await harness.store.getState().refreshActions();
    expect(harness.store.getState().messages[keyOfLast(harness.store)]).not.toHaveProperty(
      'actions',
    );
  });

  it('une relecture faite pour une conversation quittée depuis ne change rien', async () => {
    const reads = laterReads(withActions([pending]));
    const harness = setup(reads.handler);
    await openConversation(harness);

    const stale = harness.store.getState().refreshActions();
    await waitFor(() => {
      expect(reads.reads()).toBe(2);
    });
    // Left, then opened again: the same messages are on screen, read anew.
    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    const reopen = harness.store.getState().open(CONVERSATION_ID);
    await waitFor(() => {
      expect(reads.reads()).toBe(3);
    });
    reads.answer(json({ messages: withActions([pending]) }), 'last');
    await reopen;
    reads.answer(json({ messages: withActions([created]) }));
    await stale;

    expect(lastActions(harness)).toEqual([pending]);
  });
});

describe('réponse en cours', () => {
  it.each(['streaming', 'retrying'] as const)('« %s » : la réponse arrive', (status) => {
    expect(isLive(status)).toBe(true);
  });

  it.each(['complete', 'interrupted', 'error', 'unsent', undefined] as const)(
    '« %s » : aucune réponse n’arrive',
    (status) => {
      expect(isLive(status)).toBe(false);
    },
  );
});

describe('photos du message auquel répond Murphy', () => {
  const photo = (n: number) => ({
    id: `00000000-0000-4000-8000-0000000000b${String(n)}`,
    width: 1600,
    height: 1200,
  });

  function item(
    key: string,
    role: 'user' | 'assistant',
    more: Partial<ChatMessage> = {},
  ): ChatMessage {
    return { key, id: key, role, content: '', status: 'complete', ...more };
  }

  function state(...items: ChatMessage[]) {
    return {
      keys: items.map(({ key }) => key),
      messages: Object.fromEntries(items.map((entry) => [entry.key, entry])),
    };
  }

  it('compte les photos du message du propriétaire juste avant la réponse', () => {
    const conversation = state(
      item('u1', 'user', { photos: [photo(1)] }),
      item('a1', 'assistant'),
      item('u2', 'user', { photos: [photo(2), photo(3)] }),
      item('a2', 'assistant', { status: 'streaming' }),
    );

    expect(photosAnswered(conversation, 'a1')).toBe(1);
    expect(photosAnswered(conversation, 'a2')).toBe(2);
  });

  it('donne 0 sans photo, pour une réponse en tête, un message du propriétaire ou une clé inconnue', () => {
    const conversation = state(
      item('a0', 'assistant'),
      item('u1', 'user'),
      item('a1', 'assistant'),
      item('u2', 'user', { photos: [photo(1)] }),
    );

    expect(photosAnswered(conversation, 'a0')).toBe(0);
    expect(photosAnswered(conversation, 'a1')).toBe(0);
    expect(photosAnswered(conversation, 'u2')).toBe(0);
    expect(photosAnswered(conversation, 'inconnue')).toBe(0);
  });
});

describe('documents du message auquel répond Murphy', () => {
  const document = (n: number) => ({
    id: `00000000-0000-4000-8000-0000000000c${String(n)}`,
    name: `doc-${String(n)}.pdf`,
    kind: 'pdf' as const,
    bytes: 1000,
    pages: 2,
  });

  function item(
    key: string,
    role: 'user' | 'assistant',
    more: Partial<ChatMessage> = {},
  ): ChatMessage {
    return { key, id: key, role, content: '', status: 'complete', ...more };
  }

  function state(...items: ChatMessage[]) {
    return {
      keys: items.map(({ key }) => key),
      messages: Object.fromEntries(items.map((entry) => [entry.key, entry])),
    };
  }

  it('compte les documents du message du propriétaire juste avant la réponse', () => {
    const conversation = state(
      item('u1', 'user', { documents: [document(1)] }),
      item('a1', 'assistant'),
      item('u2', 'user', { documents: [document(2), document(3)] }),
      item('a2', 'assistant', { status: 'streaming' }),
    );

    expect(documentsAnswered(conversation, 'a1')).toBe(1);
    expect(documentsAnswered(conversation, 'a2')).toBe(2);
  });

  it('donne 0 sans document, pour une réponse en tête, un message du propriétaire ou une clé inconnue', () => {
    const conversation = state(
      item('a0', 'assistant'),
      item('u1', 'user'),
      item('a1', 'assistant'),
      item('u2', 'user', { documents: [document(1)] }),
    );

    expect(documentsAnswered(conversation, 'a0')).toBe(0);
    expect(documentsAnswered(conversation, 'a1')).toBe(0);
    expect(documentsAnswered(conversation, 'u2')).toBe(0);
    expect(documentsAnswered(conversation, 'inconnue')).toBe(0);
  });
});

describe('tour lancé par l’appli (#333)', () => {
  const TURN_PATH = `/conversations/${CONVERSATION_ID}/training-turn`;
  const turnStart = { type: 'start', assistantMessageId: ASSISTANT_ID } as const;

  /** A store whose training turns open a stream the test feeds, or answer `refusal`. */
  function setupTurn(refusal?: () => Response): Harness {
    const streams: FakeStream[] = [];
    const harness = setup((request) => {
      if (request.method !== 'POST' || request.path !== TURN_PATH) return undefined;
      if (refusal !== undefined) return refusal();
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    });
    return { ...harness, streams };
  }

  it('ouvre la discussion, lance le tour sans bulle du propriétaire, et suit la réponse', async () => {
    const harness = setupTurn();

    await expect(
      harness.store.getState().startTurn(CONVERSATION_ID, { reason: 'week-review' }),
    ).resolves.toBe(true);

    const post = harness.requests.find((r) => r.method === 'POST');
    expect(post).toMatchObject({ path: TURN_PATH, body: { reason: 'week-review' } });
    expect(harness.store.getState().replying).toBe(true);
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });
    const stream = harness.streams[0];
    if (stream === undefined) throw new Error('Flux absent');
    stream.push(turnStart, delta('Belle semaine.'), done);
    stream.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store)).toEqual([
      ['user', 'Une recette de crêpes ?', 'complete'],
      ['assistant', 'Voici…', 'complete'],
      ['assistant', 'Belle semaine.', 'complete'],
    ]);
  });

  it('lance le briefing du matin sur sa route, sans corps (#386)', async () => {
    const briefingPath = `/conversations/${CONVERSATION_ID}/briefing-turn`;
    const streams: FakeStream[] = [];
    const harness = setup((request) => {
      if (request.method !== 'POST' || request.path !== briefingPath) return undefined;
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    });

    await expect(
      harness.store.getState().startTurn(CONVERSATION_ID, { reason: 'briefing' }),
    ).resolves.toBe(true);

    const post = harness.requests.find((r) => r.method === 'POST');
    expect(post).toMatchObject({ path: briefingPath, body: undefined });
    expect(countRequests(harness, 'POST', TURN_PATH)).toBe(0);
    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });
    const stream = streams[0];
    if (stream === undefined) throw new Error('Flux absent');
    stream.push(turnStart, delta('**Agenda** : rien.'), done);
    stream.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', '**Agenda** : rien.', 'complete']);
  });

  it('l’écran qui s’ouvre pendant la lecture la partage : le tour part quand même (#538)', async () => {
    // Une seconde lecture, si elle partait, répondrait après la première : c'est elle qui
    // laissait le tour sans discussion chargée.
    let reads = 0;
    let releaseSecond!: () => void;
    const second = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const harness = setup((request) => {
      if (request.method === 'POST' && request.path === TURN_PATH) {
        return fakeStream(request.signal).response;
      }
      if (request.method !== 'GET' || request.path !== MESSAGES_PATH) return undefined;
      reads += 1;
      return reads === 1
        ? json({ messages: history })
        : second.then(() => json({ messages: history }));
    });
    const store = harness.store.getState();

    // Le briefing ouvre l'écran dès que la discussion du jour est connue : son `open` arrive
    // pendant la lecture que `startTurn` a lancée.
    const launched = store.startTurn(CONVERSATION_ID, { reason: 'week-review' });
    const screenOpen = store.open(CONVERSATION_ID);

    const result = await launched;
    releaseSecond();
    await screenOpen;
    expect(result).toBe(true);
    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(1);
    expect(countRequests(harness, 'POST', TURN_PATH)).toBe(1);
    expect(harness.store.getState().replying).toBe(true);
  });

  it('une ouverture après une lecture échouée relit la discussion (#538)', async () => {
    let fail = true;
    const harness = setup((request) =>
      fail && request.method === 'GET' && request.path === MESSAGES_PATH
        ? envelope(500, 'internal', 'Erreur.')
        : undefined,
    );

    await harness.store.getState().open(CONVERSATION_ID);
    expect(harness.store.getState().loaded).toBe(false);
    fail = false;
    await harness.store.getState().open(CONVERSATION_ID);

    expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(2);
    expect(harness.store.getState().loaded).toBe(true);
  });

  it('un double appui ne lance qu’un tour', async () => {
    const harness = setupTurn();
    const store = harness.store.getState();

    const results = await Promise.all([
      store.startTurn(CONVERSATION_ID, { reason: 'week-review' }),
      store.startTurn(CONVERSATION_ID, { reason: 'week-review' }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(countRequests(harness, 'POST', TURN_PATH)).toBe(1);
  });

  it.each(['Murphy a déjà répondu.', 'Ce programme n’est plus en cours.'])(
    'un tour refusé (409, « %s ») : le message du serveur est dit, la discussion est relue (#336)',
    async (message) => {
      const harness = setupTurn(() => envelope(409, 'conflict', message));

      await harness.store.getState().startTurn(CONVERSATION_ID, { reason: 'week-review' });

      await waitFor(() => {
        expect(countRequests(harness, 'GET', MESSAGES_PATH)).toBe(2);
      });
      expect(harness.store.getState().error).toBe(message);
      expect(harness.store.getState().replying).toBe(false);
      expect(shown(harness.store)).toEqual([
        ['user', 'Une recette de crêpes ?', 'complete'],
        ['assistant', 'Voici…', 'complete'],
      ]);
    },
  );
});

describe('la suite d’une carte d’un service (#499)', () => {
  const TRAINING_PATH = `/conversations/${CONVERSATION_ID}/training-turn`;
  const ACTION_PATH = `/conversations/${CONVERSATION_ID}/action-turn`;
  const CARD_ID = '00000000-0000-4000-8000-0000000000a9';
  const TURN = { reason: 'action-decided', actionId: CARD_ID } as const;
  const turnStart = { type: 'start', assistantMessageId: ASSISTANT_ID } as const;

  /** A store whose turns open streams the test feeds, by path. */
  function setupTurns() {
    const streams = new Map<string, FakeStream[]>();
    const harness = setup((request) => {
      if (request.method !== 'POST' || ![TRAINING_PATH, ACTION_PATH].includes(request.path)) {
        return undefined;
      }
      const stream = fakeStream(request.signal);
      streams.set(request.path, [...(streams.get(request.path) ?? []), stream]);
      return stream.response;
    });
    const streamOf = async (path: string): Promise<FakeStream> => {
      await waitFor(() => {
        expect(streams.get(path)?.length).toBe(1);
      });
      const stream = streams.get(path)?.[0];
      if (stream === undefined) throw new Error('Flux absent');
      return stream;
    };
    return { harness, streamOf };
  }

  it('se lance tout de suite quand aucune réponse n’est en cours', async () => {
    const { harness, streamOf } = setupTurns();
    await harness.store.getState().open(CONVERSATION_ID);

    harness.store.getState().startTurnAfterReply(CONVERSATION_ID, TURN);

    const stream = await streamOf(ACTION_PATH);
    const post = harness.requests.find((r) => r.method === 'POST');
    expect(post).toMatchObject({ path: ACTION_PATH, body: { actionId: CARD_ID } });
    stream.push(turnStart, delta('Ta note est créée.'), done);
    stream.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ta note est créée.', 'complete']);
  });

  it('attend la fin de la réponse en cours : Murphy ne répond jamais deux fois à la fois', async () => {
    const { harness, streamOf } = setupTurns();
    await harness.store.getState().startTurn(CONVERSATION_ID, { reason: 'week-review' });
    const first = await streamOf(TRAINING_PATH);

    harness.store.getState().startTurnAfterReply(CONVERSATION_ID, TURN);
    expect(countRequests(harness, 'POST', ACTION_PATH)).toBe(0);

    first.push(turnStart, delta('Belle semaine.'), done);
    first.close();
    const next = await streamOf(ACTION_PATH);
    next.push({ ...turnStart, assistantMessageId: CARD_ID }, delta('Ta note est créée.'), done);
    next.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    // The conversation is read again before the turn (`startTurn`): the fake server's messages,
    // then the turn after the card.
    expect(shown(harness.store).at(-1)).toEqual(['assistant', 'Ta note est créée.', 'complete']);
    expect(countRequests(harness, 'POST', ACTION_PATH)).toBe(1);
  });

  it('compte les tours demandés qui ne répondent pas encore, sans trou entre deux (#522)', async () => {
    const { harness, streamOf } = setupTurns();
    await harness.store.getState().open(CONVERSATION_ID);
    /** Each change: whether nothing goes on any more, and the text of the last message then. */
    const seen: [boolean, string | undefined][] = [];
    harness.store.subscribe((state) => {
      const key = state.keys.at(-1);
      const idle = !state.replying && state.turnsStarting === 0;
      seen.push([idle, key === undefined ? undefined : state.messages[key]?.content]);
    });

    // Lancé : la discussion est relue d'abord, le tour compte déjà.
    const launched = harness.store.getState().startTurn(CONVERSATION_ID, {
      reason: 'week-review',
    });
    expect(harness.store.getState().turnsStarting).toBe(1);
    await launched;
    expect(harness.store.getState()).toMatchObject({ replying: true, turnsStarting: 0 });

    // Demandé pendant la réponse : compté jusqu'à ce que sa propre réponse commence.
    harness.store.getState().startTurnAfterReply(CONVERSATION_ID, TURN);
    expect(harness.store.getState().turnsStarting).toBe(1);
    const first = await streamOf(TRAINING_PATH);
    first.push(turnStart, delta('Belle semaine.'), done);
    first.close();
    const next = await streamOf(ACTION_PATH);
    next.push({ ...turnStart, assistantMessageId: CARD_ID }, delta('Ta note est créée.'), done);
    next.close();
    await waitFor(() => {
      expect(harness.store.getState()).toMatchObject({ replying: false, turnsStarting: 0 });
    });
    // Jamais « rien en cours » avant la fin du second tour.
    expect(seen.find(([idle]) => idle)?.[1]).toBe('Ta note est créée.');
  });

  it('un arrêt pendant que la discussion est relue annule le tour avant son flux (#522)', async () => {
    const { harness, streamOf } = setupTurns();
    await harness.store.getState().open(CONVERSATION_ID);

    const launched = harness.store.getState().startTurn(CONVERSATION_ID, TURN);
    harness.store.getState().stop();

    await expect(launched).resolves.toBe(false);
    expect(countRequests(harness, 'POST', ACTION_PATH)).toBe(0);
    expect(harness.store.getState()).toMatchObject({ replying: false, turnsStarting: 0 });

    // Le tour suivant n'en est pas gêné.
    await expect(harness.store.getState().startTurn(CONVERSATION_ID, TURN)).resolves.toBe(true);
    await streamOf(ACTION_PATH);
  });

  it('un tour en attente oublié avec la discussion ne compte plus (#522)', async () => {
    const { harness, streamOf } = setupTurns();
    await harness.store.getState().startTurn(CONVERSATION_ID, { reason: 'week-review' });
    await streamOf(TRAINING_PATH);
    harness.store.getState().startTurnAfterReply(CONVERSATION_ID, TURN);

    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(harness.store.getState().turnsStarting).toBe(0);
  });

  it('est oubliée quand la discussion est quittée avant la fin de la réponse', async () => {
    const { harness, streamOf } = setupTurns();
    await harness.store.getState().startTurn(CONVERSATION_ID, { reason: 'week-review' });
    await streamOf(TRAINING_PATH);

    harness.store.getState().startTurnAfterReply(CONVERSATION_ID, TURN);
    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(countRequests(harness, 'POST', ACTION_PATH)).toBe(0);
  });
});

describe('messages en attente hors connexion (#463 D)', () => {
  const LAST_ID = history.at(-1)?.id ?? '';

  /** A server cut, then back: `messages` is what it holds. */
  function network(outbox: ChatOutbox = memoryChatOutbox()) {
    const state = {
      online: true,
      messages: [...history] as Message[],
      /** Reads that still answer, the network cut after them; `null`: no limit. */
      readsLeft: null as number | null,
    };
    const harness = setup(
      (request) => {
        if (!state.online) return offline();
        if (state.readsLeft !== null) {
          if (state.readsLeft === 0) return offline();
          if (request.method === 'GET') state.readsLeft -= 1;
          else return offline();
        }
        if (request.method === 'GET' && request.path === MESSAGES_PATH)
          return json({ messages: state.messages });
        return undefined;
      },
      { outbox },
    );
    return { harness, state, outbox };
  }

  function posted(harness: Harness): unknown[] {
    return harness.requests
      .filter((request) => request.method === 'POST' && request.path === MESSAGES_PATH)
      .map((request) => (request.body as { content: string }).content);
  }

  function waitingTexts(harness: Harness): string[] {
    const { keys, messages } = harness.store.getState();
    return keys.flatMap((key) => {
      const item = messages[key];
      return item?.waiting === undefined ? [] : [item.content];
    });
  }

  /** Writes `text` with the network cut: it ends waiting. */
  async function writeOffline(harness: Harness, text: string): Promise<void> {
    expect(harness.store.getState().send(text)).toBe(true);
    await waitFor(() => {
      expect(waitingTexts(harness)).toContain(text);
    });
  }

  it('sans réseau, et la relecture non plus : le message attend, gardé sur le téléphone', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;

    await writeOffline(harness, 'J’ai mal au genou');

    expect(shown(harness.store).at(-1)).toEqual(['user', 'J’ai mal au genou', 'unsent']);
    expect(harness.store.getState().replying).toBe(false);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toMatchObject([
      { text: 'J’ai mal au genou', afterId: LAST_ID },
    ]);
  });

  it('une erreur du serveur garde « Non envoyé » et « Réessayer » : rien n’attend', async () => {
    const outbox = memoryChatOutbox();
    const harness = setup(
      (request) =>
        request.method === 'POST'
          ? envelope(500, 'internal', 'Erreur interne du serveur.')
          : undefined,
      { outbox },
    );
    await openConversation(harness);

    harness.store.getState().send('Et des gaufres ?');

    await waitFor(() => {
      expect(shown(harness.store).at(-1)?.[2]).toBe('unsent');
    });
    expect(waitingTexts(harness)).toEqual([]);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
  });

  it('un message avec des documents n’attend pas : « Non envoyé », comme avant', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    const documents = [
      {
        id: '00000000-0000-4000-8000-0000000000d1',
        name: 'contrat.pdf',
        kind: 'pdf' as const,
        bytes: 1200000,
        pages: 12,
      },
    ];

    harness.store.getState().send('Lis', [], documents);

    await waitFor(() => {
      expect(shown(harness.store).at(-1)?.[2]).toBe('unsent');
    });
    expect(waitingTexts(harness)).toEqual([]);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
  });

  it('on peut en écrire d’autres : ils attendent derrière, sans essayer le réseau', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    const posts = posted(harness).length;

    await writeOffline(harness, 'Second');

    expect(posted(harness)).toHaveLength(posts);
    expect(waitingTexts(harness)).toEqual(['Premier', 'Second']);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toMatchObject([
      { text: 'Premier' },
      { text: 'Second' },
    ]);
  });

  it('au retour du réseau, ils partent dans l’ordre, chacun après la réponse au précédent', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    await writeOffline(harness, 'Second');

    state.online = true;
    await harness.store.getState().reload();

    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });
    expect(posted(harness).at(-1)).toBe('Premier');
    // Le second attend encore, après le premier et sa réponse.
    expect(shown(harness.store).slice(history.length)).toEqual([
      ['user', 'Premier', 'complete'],
      ['assistant', '', 'streaming'],
      ['user', 'Second', 'unsent'],
    ]);
    harness.streams[0]?.push(start, delta('Noté.'), done);

    await waitFor(() => {
      expect(harness.streams).toHaveLength(2);
    });
    expect(posted(harness).at(-1)).toBe('Second');
    // Le serveur tient le premier : il n'est plus gardé.
    await expect(outbox.list(CONVERSATION_ID)).resolves.toMatchObject([{ text: 'Second' }]);
    harness.streams[1]?.push(
      {
        type: 'start',
        userMessageId: '00000000-0000-4000-8000-0000000000f2',
        assistantMessageId: '00000000-0000-4000-8000-0000000000f3',
      },
      done,
    );
    await waitFor(async () => {
      await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
    });
    expect(waitingTexts(harness)).toEqual([]);
  });

  it('pas de doublon : un message que le serveur a déjà n’est pas renvoyé', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');

    // Le serveur l'avait pris avant la coupure.
    state.messages = [...history, message('user', 'Premier'), message('assistant', 'Noté.')];
    state.online = true;
    await harness.store.getState().reload();
    await tick();

    expect(posted(harness)).toEqual(['Premier']);
    expect(waitingTexts(harness)).toEqual([]);
    expect(shown(harness.store).slice(history.length)).toEqual([
      ['user', 'Premier', 'complete'],
      ['assistant', 'Noté.', 'complete'],
    ]);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
  });

  it('l’appli fermée puis rouverte : les messages gardés s’affichent, puis partent', async () => {
    const outbox = memoryChatOutbox();
    await outbox.add(CONVERSATION_ID, {
      id: 'gardé',
      text: 'Écrit hier soir',
      afterId: LAST_ID,
      at: '2026-12-24T21:00:00.000Z',
    });
    const { harness } = network(outbox);

    await openConversation(harness);

    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });
    expect(posted(harness)).toEqual(['Écrit hier soir']);
  });

  it('pendant qu’un envoi d’ailleurs tient la conversation, rien ne part d’ici', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    outbox.hold(CONVERSATION_ID);

    state.online = true;
    await harness.store.getState().reload();
    await tick();

    expect(posted(harness)).toEqual(['Premier']);
    expect(waitingTexts(harness)).toEqual(['Premier']);
  });

  it('renvoyé, mais le réseau repart aussitôt : il attend encore, à sa place, gardé une fois', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    await writeOffline(harness, 'Second');

    // Le réseau revient le temps d'une lecture, puis repart pendant l'envoi.
    state.readsLeft = 1;
    state.online = true;
    await harness.store.getState().reload();

    await waitFor(() => {
      expect(posted(harness)).toHaveLength(2);
    });
    await waitFor(() => {
      expect(waitingTexts(harness)).toEqual(['Premier', 'Second']);
    });
    await expect(outbox.list(CONVERSATION_ID)).resolves.toMatchObject([
      { text: 'Premier' },
      { text: 'Second' },
    ]);
  });

  it('« Annuler l’envoi » retire le message, du téléphone aussi', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');

    expect(harness.store.getState().cancelWaiting(keyOfLast(harness.store))).toBe(true);

    expect(shown(harness.store)).toHaveLength(history.length);
    await waitFor(async () => {
      await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
    });
    // Un message qui n'attend pas ne s'annule pas.
    expect(harness.store.getState().cancelWaiting(LAST_ID)).toBe(false);
  });

  it('le serveur l’a pris (« start »), puis la réponse est coupée sans réseau : il n’attend plus et ne repart pas', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    state.online = true;
    await harness.store.getState().reload();
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });

    harness.streams[0]?.push(start, delta('Je '));
    // Le serveur le tient : il a son id.
    await waitFor(() => {
      expect(Object.values(harness.store.getState().messages)).toContainEqual(
        expect.objectContaining({ content: 'Premier', id: USER_ID }),
      );
    });
    state.online = false;
    harness.streams[0]?.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    await tick();

    expect(waitingTexts(harness)).toEqual([]);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toEqual([]);
    state.online = true;
    state.messages = [
      ...history,
      message('user', 'Premier'),
      message('assistant', 'Je ', 'interrupted'),
    ];
    await harness.store.getState().reload();
    await tick();
    expect(posted(harness)).toEqual(['Premier', 'Premier']);
  });

  it('pendant un envoi depuis l’attente, la conversation est tenue jusqu’à « start »', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    state.online = true;
    await harness.store.getState().reload();
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });

    expect(outbox.busy(CONVERSATION_ID)).toBe(true);
    harness.streams[0]?.push(start);
    await waitFor(() => {
      expect(outbox.busy(CONVERSATION_ID)).toBe(false);
    });
  });

  it('quittée pendant cet envoi, la conversation reste tenue le temps que le serveur l’enregistre', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    state.online = true;
    await harness.store.getState().reload();
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });

    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(outbox.busy(CONVERSATION_ID)).toBe(true);
    harness.timers.advance(WAITING_HOLD_AFTER_STOP_MS);
    expect(outbox.busy(CONVERSATION_ID)).toBe(false);
  });

  it('une réponse en erreur, le réseau présent : le message suivant part', async () => {
    const { harness, state } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    await writeOffline(harness, 'Second');
    state.online = true;
    await harness.store.getState().reload();
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });

    harness.streams[0]?.push(start, { type: 'error', code: 'internal', message: 'Panne.' });

    await waitFor(() => {
      expect(harness.streams).toHaveLength(2);
    });
    expect(posted(harness).at(-1)).toBe('Second');
  });

  it('une réponse coupée, le réseau présent : le message suivant part', async () => {
    const { harness, state } = network();
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');
    await writeOffline(harness, 'Second');
    state.online = true;
    await harness.store.getState().reload();
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });

    state.messages = [
      ...history,
      message('user', 'Premier'),
      message('assistant', '', 'interrupted'),
    ];
    harness.streams[0]?.push(start);
    await waitFor(() => {
      expect(harness.store.getState().messages[keyOfLast(harness.store)]).toBeDefined();
    });
    harness.streams[0]?.close();

    await waitFor(() => {
      expect(harness.streams).toHaveLength(2);
    });
    expect(posted(harness).at(-1)).toBe('Second');
  });

  it('annulé pendant que le téléphone relit ses messages : ni remis ni envoyé', async () => {
    const base = memoryChatOutbox();
    const gate: { open?: () => void; shut: boolean } = { shut: false };
    const outbox: ChatOutbox = {
      ...base,
      async list(conversationId) {
        const kept = await base.list(conversationId);
        if (gate.shut)
          await new Promise<void>((resolve) => {
            gate.open = resolve;
          });
        return kept;
      },
    };
    const { harness, state } = network(outbox);
    await openConversation(harness);
    state.online = false;
    await writeOffline(harness, 'Premier');

    gate.shut = true;
    state.online = true;
    await harness.store.getState().reload();
    await waitFor(() => {
      expect(gate.open).toBeDefined();
    });
    expect(harness.store.getState().cancelWaiting(keyOfLast(harness.store))).toBe(true);
    gate.shut = false;
    gate.open?.();
    await tick();

    expect(posted(harness)).toEqual(['Premier']);
    expect(shown(harness.store)).toHaveLength(history.length);
  });

  it('un message dit à voix haute garde sa marque en attente, et la renvoie', async () => {
    const { harness, state, outbox } = network();
    await openConversation(harness);
    state.online = false;
    expect(harness.store.getState().send('Premier', [], [], { spoken: true })).toBe(true);
    await waitFor(() => {
      expect(waitingTexts(harness)).toEqual(['Premier']);
    });
    expect(harness.store.getState().send('Second', [], [], { spoken: true })).toBe(true);
    await expect(outbox.list(CONVERSATION_ID)).resolves.toMatchObject([
      { text: 'Premier', spoken: true },
      { text: 'Second', spoken: true },
    ]);

    state.online = true;
    await harness.store.getState().reload();
    await waitFor(() => {
      expect(harness.streams).toHaveLength(1);
    });
    const bodies = harness.requests
      .filter((request) => request.method === 'POST' && request.path === MESSAGES_PATH)
      .map((request) => request.body);
    expect(bodies.at(-1)).toEqual({ content: 'Premier', spoken: true });
  });
});
