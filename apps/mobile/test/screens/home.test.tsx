import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { colors, MIN_TOUCH } from '../../src/theme';
import {
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  conversation,
  delta,
  done,
  envelope,
  fakeStream,
  json,
  serve,
  start,
  type FakeStream,
  type Request,
} from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
const NEW_ID = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
const NEW_MESSAGES_PATH = `/conversations/${NEW_ID}/messages`;
const OFFLINE_MESSAGE = 'Murphy fait dodo : impossible de joindre le serveur.';

interface Server {
  requests: Request[];
  streams: FakeStream[];
}

type Override = (request: Request) => Response | Promise<Response> | undefined;

/**
 * The server: `list` answers `GET /conversations`; a creation gives `NEW_ID`; each send opens a
 * stream fed by the test; messages are always empty. `override` answers first; `undefined` falls
 * back to this default.
 */
function startServer(
  list: (request: Request) => Response | Promise<Response> = () => json({ conversations: [] }),
  override?: Override,
): Server {
  const streams: FakeStream[] = [];
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    const answer = override?.(request);
    if (answer !== undefined) return answer;
    if (request.method === 'GET' && request.path === '/conversations') return list(request);
    if (request.method === 'POST' && request.path === '/conversations')
      return json(conversation(NEW_ID, null), 201);
    if (request.method === 'GET' && request.path.endsWith('/messages'))
      return json({ messages: [] });
    if (request.method === 'POST' && request.path.endsWith('/messages')) {
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    }
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
  return { requests, streams };
}

/** A request that waits until the test answers it. */
function held(): { answer: (response: Response) => void; respond: () => Promise<Response> } {
  let answer: (response: Response) => void = () => undefined;
  return {
    answer: (response) => {
      answer(response);
    },
    respond: () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
  };
}

function summary(requests: Request[]): string[] {
  return requests.map((r) => `${r.method} ${r.path}`);
}

function count(requests: Request[], method: string, path: string): number {
  return requests.filter((r) => r.method === method && r.path === path).length;
}

/** Opens the app on the opening screen, and waits for the conversation list. */
async function openApp(): Promise<void> {
  await renderRouter('./src/app');
  await waitFor(() => {
    expect(useConversationStore.getState().loaded).toBe(true);
  });
}

function input(): ReturnType<typeof screen.getByLabelText> {
  return screen.getByLabelText('Message pour Murphy');
}

async function sendText(text: string): Promise<void> {
  await fireEvent.changeText(input(), text);
  await fireEvent.press(screen.getByRole('button', { name: 'Envoyer' }));
}

async function openMenu(): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: 'Ouvrir le menu' }));
}

function menuButton(name: string): ReturnType<typeof screen.getByTestId> {
  return within(screen.getByTestId('drawer-content')).getByRole('button', { name });
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({ settings: undefined });
  fetchMock.mockReset();
  // Comme au lancement de l'appli : aucune conversation ouverte (les stores survivent aux tests).
  useMessageStore.setState({ conversationId: null, loaded: false });
  useConversationStore.setState({
    conversations: [],
    loaded: false,
    error: null,
    redirect: null,
    connectivity: 'online',
  });
});

describe('écran Nouvelle discussion', () => {
  it('montre la mascotte en grand, « Salut, moi c’est Murphy. », « De quoi veux-tu parler ? » et la barre de saisie', async () => {
    startServer();

    await openApp();

    const mascot = screen.getByLabelText('Murphy est content');
    expect(mascot).toBeOnTheScreen();
    expect(mascot).toHaveStyle({ width: 96, height: 96 });
    expect(screen.getByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
    expect(screen.getByText('De quoi veux-tu parler ?')).toBeOnTheScreen();
    expect(input()).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
    expect(screen.getByTestId('home-screen')).toHaveStyle({ backgroundColor: colors.background });
  });

  it('a un bouton ☰ qui ouvre le menu, avec une zone tactile d’au moins 44 px', async () => {
    startServer();
    await openApp();
    const button = screen.getByRole('button', { name: 'Ouvrir le menu' });
    expect(button).toHaveStyle({ minWidth: MIN_TOUCH, minHeight: MIN_TOUCH });

    await openMenu();

    expect(screen.getByTestId('drawer-content')).toBeOnTheScreen();
  });
});

describe('ouverture de l’appli', () => {
  it('sans conversation, s’ouvre sur Nouvelle discussion sans créer de conversation ni lire de messages', async () => {
    const { requests } = startServer();

    await openApp();

    expect(screen).toHavePathname('/');
    expect(screen.getByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
    expect(summary(requests)).toEqual(['GET /conversations']);
  });

  it('ouvre la conversation la plus récente quand il y en a', async () => {
    const older = { ...conversation(OTHER_CONVERSATION_ID), updatedAt: '2026-11-29T09:00:00.000Z' };
    const { requests } = startServer(() =>
      json({ conversations: [conversation(CONVERSATION_ID), older] }),
    );

    await renderRouter('./src/app');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('ne lit la liste qu’une fois au lancement : l’écran et le layout partagent la lecture', async () => {
    const { requests } = startServer(() =>
      json({ conversations: [conversation(CONVERSATION_ID)] }),
    );

    await renderRouter('./src/app');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(count(requests, 'GET', '/conversations')).toBe(1);
  });

  it('montre Nouvelle discussion pendant la lecture de la liste', async () => {
    const list = held();
    startServer(list.respond);

    await renderRouter('./src/app');

    expect(screen.getByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
    expect(screen).toHavePathname('/');
    // La lecture en cours serait partagée par celles des tests suivants : elle se termine ici.
    await act(async () => {
      list.answer(json({ conversations: [conversation(CONVERSATION_ID)] }));
      await Promise.resolve();
    });
  });

  it('serveur injoignable : reste sur Nouvelle discussion, et le bandeau le dit', async () => {
    const { requests } = startServer(() => Promise.reject(new TypeError('Network request failed')));

    await renderRouter('./src/app');

    expect(await screen.findByText('Murphy fait dodo')).toBeOnTheScreen();
    expect(screen).toHavePathname('/');
    expect(screen.getByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('ouvre les Réglages avec « Code d’accès incorrect. » quand le code est refusé', async () => {
    startServer(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));

    await renderRouter('./src/app');

    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });
    expect(screen.getByText("Code d'accès incorrect.")).toBeOnTheScreen();
  });

  it('ne quitte pas l’écran ouvert entre-temps quand la liste arrive', async () => {
    const list = held();
    startServer(list.respond);
    await renderRouter('./src/app');
    await act(() => {
      router.push('/settings');
    });

    await act(async () => {
      list.answer(json({ conversations: [conversation(CONVERSATION_ID)] }));
      await Promise.resolve();
    });

    expect(screen).toHavePathname('/settings');
  });

  it('ne rouvre pas les Réglages pour un refus arrivé après avoir quitté l’écran', async () => {
    const list = held();
    startServer(list.respond);
    await renderRouter('./src/app');
    await act(() => {
      router.push('/settings');
    });

    await act(async () => {
      list.answer(envelope(401, 'unauthorized', "Code d'accès incorrect."));
      await Promise.resolve();
    });

    expect(screen).toHavePathname('/settings');
    expect(screen.queryByText("Code d'accès incorrect.")).toBeNull();
  });

  it('n’emmène pas ailleurs un premier message commencé pendant la lecture de la liste', async () => {
    const list = held();
    startServer(list.respond, (request) =>
      request.method === 'POST' && request.path === '/conversations'
        ? envelope(429, 'rate_limited', 'Trop de requêtes. Réessaie dans un instant.')
        : undefined,
    );
    await renderRouter('./src/app');
    await sendText('Bonjour');
    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();

    await act(async () => {
      list.answer(json({ conversations: [conversation(CONVERSATION_ID)] }));
      await Promise.resolve();
    });

    expect(screen).toHavePathname('/');
    expect(screen.getByText('Bonjour')).toBeOnTheScreen();
  });

  it('ouverte sur une conversation (lien), ne mène pas plus tard de Nouvelle discussion à la plus récente', async () => {
    const list = held();
    const { requests } = startServer(list.respond);
    await renderRouter('./src/app', { initialUrl: `/c/${OTHER_CONVERSATION_ID}` });
    await act(() => {
      router.navigate('/');
    });

    await act(async () => {
      list.answer(json({ conversations: [conversation(CONVERSATION_ID)] }));
      await Promise.resolve();
    });

    expect(screen).toHavePathname('/');
    expect(screen.getByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
    expect(count(requests, 'GET', '/conversations')).toBe(1);
  });
});

describe('premier envoi', () => {
  it('crée la conversation, puis y envoie le message, et ouvre la discussion sans perdre le début du flux', async () => {
    const server = startServer(undefined, (request) => {
      if (request.method !== 'POST' || request.path !== NEW_MESSAGES_PATH) return undefined;
      // Les premiers événements arrivent avant même que l'écran de la discussion soit affiché.
      const stream = fakeStream(request.signal);
      server.streams.push(stream);
      stream.push(start, delta('Salut, '));
      return stream.response;
    });
    await openApp();

    await sendText('  Bonjour Murphy\n');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(await screen.findByText('Salut, ')).toBeOnTheScreen();
    expect(screen.getByText('Bonjour Murphy')).toBeOnTheScreen();
    expect(summary(server.requests)).toEqual([
      'GET /conversations',
      'POST /conversations',
      `POST ${NEW_MESSAGES_PATH}`,
    ]);
    expect(server.requests[2]?.body).toEqual({ content: 'Bonjour Murphy' });

    server.streams[0]?.push(delta('content de te voir !'), done);

    expect(await screen.findByText('Salut, content de te voir !')).toBeOnTheScreen();
    expect(await screen.findByRole('button', { name: 'Envoyer' })).toBeOnTheScreen();
    expect(count(server.requests, 'POST', '/conversations')).toBe(1);
  });

  it('montre le message pendant la création de la conversation', async () => {
    const creation = held();
    startServer(undefined, (request) =>
      request.method === 'POST' && request.path === '/conversations'
        ? creation.respond()
        : undefined,
    );
    await openApp();

    await sendText('Bonjour');

    expect(screen.getByText('Bonjour')).toBeOnTheScreen();
    expect(input()).toHaveDisplayValue('');
    expect(screen.queryByText('Non envoyé ·')).toBeNull();
    await act(async () => {
      creation.answer(json(conversation(NEW_ID, null), 201));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
  });

  it('pendant la création, un autre message n’est pas envoyé : il reste dans la barre de saisie', async () => {
    const creation = held();
    const server = startServer(undefined, (request) =>
      request.method === 'POST' && request.path === '/conversations'
        ? creation.respond()
        : undefined,
    );
    await openApp();
    await sendText('Bonjour');

    await sendText('Et aussi');

    expect(input()).toHaveDisplayValue('Et aussi');
    await act(async () => {
      creation.answer(json(conversation(NEW_ID, null), 201));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(count(server.requests, 'POST', '/conversations')).toBe(1);
    expect(server.requests.at(-1)?.body).toEqual({ content: 'Bonjour' });
  });

  it('après un premier envoi réussi, l’écran revient vide : ni brouillon ni message', async () => {
    startServer();
    await openApp();
    await sendText('Bonjour');
    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });

    await openMenu();
    await fireEvent.press(screen.getByTestId('drawer-new-conversation'));

    expect(screen).toHavePathname('/');
    expect(input()).toHaveDisplayValue('');
    expect(screen.getByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
    expect(within(screen.getByTestId('home-screen')).queryByText('Bonjour')).toBeNull();
  });

  it('garde le brouillon quand on va voir une conversation puis qu’on revient', async () => {
    startServer(() => json({ conversations: [conversation(CONVERSATION_ID)] }));
    await renderRouter('./src/app');
    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    await openMenu();
    await fireEvent.press(screen.getByTestId('drawer-new-conversation'));
    await fireEvent.changeText(input(), 'Un brouillon');

    await openMenu();
    await fireEvent.press(menuButton('Recettes'));
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    await openMenu();
    await fireEvent.press(screen.getByTestId('drawer-new-conversation'));

    expect(screen).toHavePathname('/');
    expect(input()).toHaveDisplayValue('Un brouillon');
  });
});

describe('échec de la création', () => {
  const RATE_LIMITED = 'Trop de requêtes. Réessaie dans un instant.';

  it('le message est « non envoyé », avec l’erreur, et rien n’est envoyé', async () => {
    const { requests } = startServer(undefined, (request) =>
      request.method === 'POST' ? envelope(429, 'rate_limited', RATE_LIMITED) : undefined,
    );
    await openApp();

    await sendText('Bonjour');

    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();
    expect(screen.getByText('Bonjour')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Réessayer l’envoi' })).toBeOnTheScreen();
    expect(screen.getByText(RATE_LIMITED)).toBeOnTheScreen();
    expect(screen).toHavePathname('/');
    expect(summary(requests)).toEqual(['GET /conversations', 'POST /conversations']);
  });

  it('« Réessayer » recrée la conversation, envoie le message et ouvre la discussion', async () => {
    let fail = true;
    const server = startServer(undefined, (request) =>
      fail && request.method === 'POST' ? envelope(429, 'rate_limited', RATE_LIMITED) : undefined,
    );
    await openApp();
    await sendText('Bonjour');
    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();
    fail = false;

    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer l’envoi' }));

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(summary(server.requests).slice(1)).toEqual([
      'POST /conversations',
      'POST /conversations',
      `POST ${NEW_MESSAGES_PATH}`,
    ]);
    expect(server.requests.at(-1)?.body).toEqual({ content: 'Bonjour' });
    expect(await screen.findByText('Bonjour')).toBeOnTheScreen();
  });

  it('un double appui sur « Réessayer » ne crée qu’une conversation', async () => {
    let fail = true;
    const creation = held();
    const server = startServer(undefined, (request) => {
      if (request.method !== 'POST' || request.path !== '/conversations') return undefined;
      return fail ? envelope(429, 'rate_limited', RATE_LIMITED) : creation.respond();
    });
    await openApp();
    await sendText('Bonjour');
    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();
    fail = false;

    const retry = screen.getByRole('button', { name: 'Réessayer l’envoi' });
    await fireEvent.press(retry);
    await fireEvent.press(retry);
    await act(async () => {
      creation.answer(json(conversation(NEW_ID, null), 201));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(count(server.requests, 'POST', '/conversations')).toBe(2);
    expect(count(server.requests, 'POST', NEW_MESSAGES_PATH)).toBe(1);
  });

  it('hors ligne : « non envoyé », et le bandeau seul dit que le serveur est injoignable', async () => {
    startServer(undefined, (request) =>
      request.method === 'POST'
        ? Promise.reject(new TypeError('Network request failed'))
        : undefined,
    );
    await openApp();

    await sendText('Bonjour');

    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();
    expect(screen.getByText('Murphy fait dodo')).toBeOnTheScreen();
    expect(screen.queryByText(OFFLINE_MESSAGE)).toBeNull();
  });

  it('un nouveau message remplace celui qui n’a pas été envoyé', async () => {
    let fail = true;
    const server = startServer(undefined, (request) =>
      fail && request.method === 'POST' ? envelope(429, 'rate_limited', RATE_LIMITED) : undefined,
    );
    await openApp();
    await sendText('Bonjour');
    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();
    fail = false;

    await sendText('Bonsoir');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(server.requests.at(-1)?.body).toEqual({ content: 'Bonsoir' });
    expect(count(server.requests, 'POST', NEW_MESSAGES_PATH)).toBe(1);
  });

  it('code refusé : les Réglages s’ouvrent avec « Code d’accès incorrect. »', async () => {
    startServer(undefined, (request) =>
      request.method === 'POST'
        ? envelope(401, 'unauthorized', "Code d'accès incorrect.")
        : undefined,
    );
    await openApp();

    await sendText('Bonjour');

    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });
    expect(screen.getByText("Code d'accès incorrect.")).toBeOnTheScreen();
  });
});
