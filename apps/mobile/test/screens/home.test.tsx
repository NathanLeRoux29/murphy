import { router } from 'expo-router';
import {
  act,
  fireEvent,
  getDefaultNormalizer,
  renderRouter,
  screen,
  waitFor,
  within,
} from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import type { Greeting } from '@murphy/shared';

import { localDateOf, momentOf, pickGreeting } from '../../src/format/greetings';
import { loadCachedGreetings, saveCachedGreetings } from '../../src/greetings/cache';
import { refreshGreetings } from '../../src/greetings/refresh';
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
// La mise à jour des phrases personnalisées est coupée par défaut : les tests qui la jouent
// vraiment la remettent (describe « mise à jour en tâche de fond »), les autres ne comptent pas
// ses requêtes.
jest.mock('../../src/greetings/refresh', () => ({
  refreshGreetings: jest.fn(),
}));
// Les phrases d'accueil sont espionnées sans changer leur comportement : les tests qui le
// veulent imposent le moment et la phrase tirée.
jest.mock('../../src/format/greetings', () => {
  const actual = jest.requireActual<typeof import('../../src/format/greetings')>(
    '../../src/format/greetings',
  );
  return {
    ...actual,
    momentOf: jest.fn(actual.momentOf),
    pickGreeting: jest.fn(actual.pickGreeting),
  };
});

const fetchMock = jest.mocked(appFetch);
const pickGreetingMock = jest.mocked(pickGreeting);
const momentOfMock = jest.mocked(momentOf);
const refreshGreetingsMock = jest.mocked(refreshGreetings);
const actualRefresh = jest.requireActual<typeof import('../../src/greetings/refresh')>(
  '../../src/greetings/refresh',
);
const actualGreetings = jest.requireActual<typeof import('../../src/format/greetings')>(
  '../../src/format/greetings',
);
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
  // Chaque test repart du comportement réel du tirage ; le moment est fixé pour que les tests
  // qui dépendent de l'humeur de la mascotte ne dépendent pas de l'heure réelle du serveur CI.
  pickGreetingMock.mockImplementation(actualGreetings.pickGreeting);
  momentOfMock.mockImplementation(() => 'morning');
  pickGreetingMock.mockClear();
  momentOfMock.mockClear();
  refreshGreetingsMock.mockReset();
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

describe('phrase d’accueil selon le moment', () => {
  /** Lands on Nouvelle discussion while a conversation already exists, as on a later visit. */
  async function visitAgain(): Promise<void> {
    startServer(() => json({ conversations: [conversation(CONVERSATION_ID, 'X')] }));
    await renderRouter('./src/app', { initialUrl: `/c/${OTHER_CONVERSATION_ID}` });
    await waitFor(() => {
      expect(useConversationStore.getState().conversations).toHaveLength(1);
    });
    await act(() => {
      router.navigate('/');
    });
  }

  /** The phrases the tests make Murphy draw, instead of its introduction. */
  const GREETING_A = 'Bonsoir ! Ta journée s’est bien passée ?';
  const GREETING_B = 'Café d’abord, ou on attaque direct ?';

  function draw(greetingTitle: string): void {
    pickGreetingMock.mockImplementation(() => ({
      title: greetingTitle,
      question: 'De quoi veux-tu parler ?',
    }));
  }

  it('tire une phrase du moment quand des discussions existent déjà', async () => {
    draw(GREETING_A);
    momentOfMock.mockImplementation(() => 'evening');

    await visitAgain();

    expect(screen.getByTestId('home-greeting')).toHaveTextContent(GREETING_A);
    expect(screen.getByText('De quoi veux-tu parler ?')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy est content')).toBeOnTheScreen();
    // L'horloge est injectée au tirage ; le hasard garde son défaut (Math.random).
    const [drawn] = pickGreetingMock.mock.calls.at(-1) ?? [];
    expect(drawn?.now).toBeInstanceOf(Date);
  });

  it('ne tire qu’une seule phrase à la première visite', async () => {
    draw(GREETING_A);

    await visitAgain();

    expect(screen.getByTestId('home-greeting')).toHaveTextContent(GREETING_A);
    expect(pickGreetingMock).toHaveBeenCalledTimes(1);
  });

  it('la nuit, la mascotte fait dodo', async () => {
    draw(GREETING_A);
    momentOfMock.mockImplementation(() => 'night');

    await visitAgain();

    expect(screen.getByTestId('murphy-dodo')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy fait dodo')).toBeOnTheScreen();
  });

  it('sans discussion, garde la présentation, même la nuit', async () => {
    startServer();
    momentOfMock.mockImplementation(() => 'night');

    await openApp();

    expect(screen.getByText('Salut, moi c’est Murphy.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy fait dodo')).toBeOnTheScreen();
  });

  it('ne change pas de phrase pendant la visite', async () => {
    draw(GREETING_A);

    await visitAgain();
    expect(screen.getByTestId('home-greeting')).toHaveTextContent(GREETING_A);

    draw(GREETING_B);
    // N'importe quoi qui re-rend l'écran, ici le bandeau hors ligne : la phrase reste.
    await act(() => {
      useConversationStore.getState().reportFailure({ kind: 'offline' }, null);
    });

    expect(screen.getByTestId('home-greeting')).toHaveTextContent(GREETING_A);
  });

  it('tire une nouvelle phrase au retour sur l’écran', async () => {
    draw(GREETING_A);
    await visitAgain();
    expect(screen.getByTestId('home-greeting')).toHaveTextContent(GREETING_A);

    draw(GREETING_B);
    await act(() => {
      router.navigate(`/c/${CONVERSATION_ID}`);
    });
    await act(() => {
      router.navigate('/');
    });

    expect(screen.getByTestId('home-greeting')).toHaveTextContent(GREETING_B);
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
    // La discussion créée existe : la présentation laisse place à une phrase du moment.
    expect(screen.getByTestId('home-greeting')).toBeOnTheScreen();
    expect(screen.getByText('De quoi veux-tu parler ?')).toBeOnTheScreen();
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

  it('tant qu’un message n’est pas envoyé, un nouveau reste dans la barre de saisie : seul « Réessayer » relance', async () => {
    let fail = true;
    const server = startServer(undefined, (request) =>
      fail && request.method === 'POST' ? envelope(429, 'rate_limited', RATE_LIMITED) : undefined,
    );
    await openApp();
    await sendText('Bonjour');
    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();
    fail = false;

    await sendText('Bonsoir');

    expect(input()).toHaveDisplayValue('Bonsoir');
    expect(screen.getByText('Bonjour')).toBeOnTheScreen();
    expect(count(server.requests, 'POST', '/conversations')).toBe(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer l’envoi' }));

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(server.requests.at(-1)?.body).toEqual({ content: 'Bonjour' });
  });

  it('montre le texte nettoyé dans la bulle', async () => {
    startServer(undefined, (request) =>
      request.method === 'POST' ? envelope(429, 'rate_limited', RATE_LIMITED) : undefined,
    );
    await openApp();

    await sendText('  Bonjour\n');

    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();
    // Exact text, spaces included: the default matcher would ignore them.
    const exactly = {
      normalizer: getDefaultNormalizer({ trim: false, collapseWhitespace: false }),
    };
    expect(screen.getByText('Bonjour', exactly)).toBeOnTheScreen();
  });

  it('annonce « Non envoyé » aux lecteurs d’écran', async () => {
    startServer(undefined, (request) =>
      request.method === 'POST' ? envelope(429, 'rate_limited', RATE_LIMITED) : undefined,
    );
    await openApp();

    await sendText('Bonjour');

    expect(await screen.findByText('Non envoyé ·')).toHaveProp('accessibilityLiveRegion', 'polite');
  });

  it('hors ligne ensuite, garde visible une erreur de création qui ne vient pas du réseau', async () => {
    startServer(undefined, (request) =>
      request.method === 'POST' ? envelope(429, 'rate_limited', RATE_LIMITED) : undefined,
    );
    await openApp();
    await sendText('Bonjour');
    expect(await screen.findByText(RATE_LIMITED)).toBeOnTheScreen();

    await act(() => {
      useConversationStore.getState().reportFailure({ kind: 'offline' }, null);
    });

    expect(screen.getByText('Murphy fait dodo')).toBeOnTheScreen();
    expect(screen.getByText(RATE_LIMITED)).toBeOnTheScreen();
  });

  it('à une visite suivante, la bulle et « Réessayer » restent, mais plus l’erreur', async () => {
    startServer(
      () => json({ conversations: [conversation(CONVERSATION_ID)] }),
      (request) =>
        request.method === 'POST' && request.path === '/conversations'
          ? envelope(429, 'rate_limited', RATE_LIMITED)
          : undefined,
    );
    await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
    await act(() => {
      router.navigate('/');
    });
    await sendText('Bonjour');
    expect(await screen.findByText(RATE_LIMITED)).toBeOnTheScreen();

    await act(() => {
      router.navigate(`/c/${CONVERSATION_ID}`);
    });
    await act(() => {
      router.navigate('/');
    });

    expect(screen.queryByText(RATE_LIMITED)).toBeNull();
    expect(screen.getByText('Bonjour')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Réessayer l’envoi' })).toBeOnTheScreen();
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

describe('écran quitté pendant la création', () => {
  /** A server whose creation waits for the test; X (`CONVERSATION_ID`) exists. */
  function startHeldCreation(): { server: Server; creation: ReturnType<typeof held> } {
    const creation = held();
    const server = startServer(
      () => json({ conversations: [conversation(CONVERSATION_ID)] }),
      (request) =>
        request.method === 'POST' && request.path === '/conversations'
          ? creation.respond()
          : undefined,
    );
    return { server, creation };
  }

  /** Opens the app on another conversation, then goes to Nouvelle discussion. */
  async function openNewConversation(): Promise<void> {
    await renderRouter('./src/app', { initialUrl: `/c/${OTHER_CONVERSATION_ID}` });
    await act(() => {
      router.navigate('/');
    });
  }

  async function finishCreation(creation: ReturnType<typeof held>): Promise<void> {
    await act(async () => {
      creation.answer(json(conversation(NEW_ID, null), 201));
      await Promise.resolve();
    });
    await act(async () => {
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    });
  }

  it('parti vers X, l’utilisateur y reste ; le message attend « Réessayer », qui l’envoie dans la conversation créée', async () => {
    const { server, creation } = startHeldCreation();
    await openNewConversation();
    await sendText('Bonjour');
    await act(() => {
      router.navigate(`/c/${CONVERSATION_ID}`);
    });

    await finishCreation(creation);

    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(count(server.requests, 'POST', NEW_MESSAGES_PATH)).toBe(0);

    await act(() => {
      router.navigate('/');
    });
    expect(screen.getByText('Non envoyé ·')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer l’envoi' }));

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(count(server.requests, 'POST', '/conversations')).toBe(1);
    expect(server.requests.at(-1)).toMatchObject({
      method: 'POST',
      path: NEW_MESSAGES_PATH,
      body: { content: 'Bonjour' },
    });
  });

  it('parti vers X où il écrit, puis revenu avant la fin de la création : rien n’est envoyé, la réponse de X continue', async () => {
    const { server, creation } = startHeldCreation();
    await openNewConversation();
    await sendText('Bonjour');
    await act(() => {
      router.navigate(`/c/${CONVERSATION_ID}`);
    });
    await waitFor(() => {
      expect(useMessageStore.getState().loaded).toBe(true);
    });
    await sendText('Dans X');
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    await act(() => {
      router.navigate('/');
    });

    await finishCreation(creation);

    expect(server.streams[0]?.aborted()).toBe(false);
    expect(count(server.requests, 'POST', NEW_MESSAGES_PATH)).toBe(0);
    expect(screen).toHavePathname('/');
    expect(screen.getByRole('button', { name: 'Réessayer l’envoi' })).toBeOnTheScreen();
  });

  it('parti vers X où il écrit, la réponse de X n’est pas coupée', async () => {
    const { server, creation } = startHeldCreation();
    await openNewConversation();
    await sendText('Bonjour');
    await act(() => {
      router.navigate(`/c/${CONVERSATION_ID}`);
    });
    await waitFor(() => {
      expect(useMessageStore.getState().loaded).toBe(true);
    });
    await sendText('Dans X');
    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(start, delta('Réponse X'));

    await finishCreation(creation);

    expect(server.streams[0]?.aborted()).toBe(false);
    expect(useMessageStore.getState().conversationId).toBe(CONVERSATION_ID);
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(await screen.findByText('Réponse X')).toBeOnTheScreen();
  });
});

describe('règle d’ouverture au lancement', () => {
  const OK_HEALTH = { status: 'ok', model: 'modele-de-test' };

  it('premier lancement : après l’enregistrement des Réglages, ouvre la conversation la plus récente', async () => {
    resetSecureStore();
    startServer(() => json({ conversations: [conversation(CONVERSATION_ID)] }));
    await renderRouter('./src/app');
    expect(screen).toHavePathname('/settings');
    await fireEvent.changeText(
      screen.getByLabelText('Adresse du serveur'),
      TEST_SETTINGS.serverUrl,
    );
    await fireEvent.changeText(screen.getByLabelText("Code d'accès"), TEST_SETTINGS.accessToken);

    await fireEvent.press(screen.getByRole('button', { name: 'Enregistrer' }));

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
  });

  it('code refusé au lancement puis corrigé : ouvre la conversation la plus récente', async () => {
    let refuse = true;
    startServer(() =>
      refuse
        ? envelope(401, 'unauthorized', "Code d'accès incorrect.")
        : json({ conversations: [conversation(CONVERSATION_ID)] }),
    );
    await renderRouter('./src/app');
    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });
    refuse = false;

    await fireEvent.press(screen.getByRole('button', { name: 'Enregistrer' }));

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
  });

  /** The server sleeps at launch (no call reaches it); `wake()` makes it answer, the list holding X. */
  function sleepingServer(): { wake: () => void } {
    let asleep = true;
    startServer(
      () => json({ conversations: [conversation(CONVERSATION_ID)] }),
      (request) => {
        if (asleep) return Promise.reject(new TypeError('Network request failed'));
        return request.path === '/health' ? json(OK_HEALTH) : undefined;
      },
    );
    return {
      wake: () => {
        asleep = false;
      },
    };
  }

  async function retryFromBanner(): Promise<void> {
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer de joindre le serveur' }));
    await waitFor(() => {
      expect(useConversationStore.getState().loaded).toBe(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
  }

  it('serveur endormi au lancement, puis « Réessayer » du bandeau : ouvre la conversation la plus récente', async () => {
    const server = sleepingServer();
    await renderRouter('./src/app');
    expect(await screen.findByText('Murphy fait dodo')).toBeOnTheScreen();
    server.wake();

    await retryFromBanner();

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
  });

  it('ne s’applique qu’à la première lecture réussie : une conversation venue plus tard ne fait pas quitter l’écran', async () => {
    let list: unknown[] = [];
    startServer(() => json({ conversations: list }));
    await openApp();
    list = [conversation(CONVERSATION_ID)];

    await act(async () => {
      await useConversationStore.getState().refreshList();
    });

    expect(useConversationStore.getState().conversations).toHaveLength(1);
    expect(screen).toHavePathname('/');
  });

  it('ne s’applique plus une fois que l’utilisateur a commencé à écrire', async () => {
    const server = sleepingServer();
    await renderRouter('./src/app');
    expect(await screen.findByText('Murphy fait dodo')).toBeOnTheScreen();
    await fireEvent.changeText(input(), 'Un brouillon');
    server.wake();

    await retryFromBanner();

    expect(screen).toHavePathname('/');
    expect(input()).toHaveDisplayValue('Un brouillon');
  });

  it('ne s’applique plus une fois que l’utilisateur a quitté l’écran pour une conversation', async () => {
    const server = sleepingServer();
    await renderRouter('./src/app');
    expect(await screen.findByText('Murphy fait dodo')).toBeOnTheScreen();
    await act(() => {
      router.navigate(`/c/${OTHER_CONVERSATION_ID}`);
    });
    server.wake();
    await retryFromBanner();

    await act(() => {
      router.navigate('/');
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen).toHavePathname('/');
  });
});

describe('phrases d’accueil personnalisées', () => {
  /**
   * The personalized phrase of the cache, the same for every period: whichever the CI machine's
   * real hour is, the draw always has one to pick (the tests fix the app's own moment, but the
   * cache filter keeps the module's real one).
   */
  const PERSONALIZED = {
    period: 'morning',
    title: 'Salut Sam ! Prêt pour la muscu ?',
    subtitle: 'On y va ?',
  };
  const personalizedTitle = PERSONALIZED.title;
  /** A pre-registered phrase, for the tests that fix what the draw shows. */
  const PRE_REGISTERED = 'Bonsoir ! Ta journée s’est bien passée ?';

  /** Stores `greetings` in the phone's cache, `daysAgo` days back (0 = today). */
  async function seedCache(
    daysAgo: number,
    greetings: readonly { period: string; title: string }[],
  ): Promise<void> {
    const day = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
    await saveCachedGreetings({
      date: localDateOf(day),
      greetings: greetings.map((greeting) => ({
        ...greeting,
        subtitle: 'On y va ?',
        period: greeting.period as Greeting['period'],
      })),
    });
  }

  /** The personalized phrase of every period, so the moment of the day changes nothing. */
  function personalizedOfEveryPeriod(): { period: string; title: string }[] {
    return ['morning', 'midday', 'afternoon', 'evening', 'night'].map((period) => ({
      period,
      title: personalizedTitle,
    }));
  }

  /** Lands on Nouvelle discussion while a conversation already exists, as on a later visit. */
  async function visitAgain(override?: Override): Promise<void> {
    startServer(() => json({ conversations: [conversation(CONVERSATION_ID, 'X')] }), override);
    await renderRouter('./src/app', { initialUrl: `/c/${OTHER_CONVERSATION_ID}` });
    await waitFor(() => {
      expect(useConversationStore.getState().conversations).toHaveLength(1);
    });
    await act(() => {
      router.navigate('/');
    });
  }

  function draw(greetingTitle: string): void {
    pickGreetingMock.mockImplementation(() => ({
      title: greetingTitle,
      question: 'De quoi veux-tu parler ?',
    }));
  }

  it('tire une phrase personnalisée du cache du jour, et la montre', async () => {
    await seedCache(0, personalizedOfEveryPeriod());
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.9);
    try {
      await visitAgain();
    } finally {
      randomSpy.mockRestore();
    }

    expect(screen.getByTestId('home-greeting')).toHaveTextContent(personalizedTitle);
    // Le tirage a bien porté sur la phrase personnalisée, passée au tirage.
    const [drawn] = pickGreetingMock.mock.calls.at(-1) ?? [];
    expect(drawn?.personalized).toContainEqual({
      title: personalizedTitle,
      question: 'On y va ?',
    });
  });

  it('ignore le cache d’hier : le tirage ne porte que sur les préenregistrées', async () => {
    await seedCache(1, personalizedOfEveryPeriod());
    draw(PRE_REGISTERED);

    await visitAgain();

    expect(screen.getByTestId('home-greeting')).toHaveTextContent(PRE_REGISTERED);
    const [drawn] = pickGreetingMock.mock.calls.at(-1) ?? [];
    expect(drawn?.personalized).toEqual([]);
  });

  it('la nuit, la mascotte reste en dodo, même pour une phrase personnalisée', async () => {
    await seedCache(0, personalizedOfEveryPeriod());
    momentOfMock.mockImplementation(() => 'night');
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.9);
    try {
      await visitAgain();
    } finally {
      randomSpy.mockRestore();
    }

    expect(screen.getByTestId('home-greeting')).toHaveTextContent(personalizedTitle);
    expect(screen.getByTestId('murphy-dodo')).toBeOnTheScreen();
  });

  describe('mise à jour en tâche de fond', () => {
    beforeEach(() => {
      refreshGreetingsMock.mockImplementation(actualRefresh.refreshGreetings);
    });

    /**
     * Opens the screen with the true draw, the dice fixed at `random`, and gives the phrase shown
     * at once. With a yesterday's cache the first draw can only pick a pre-registered phrase: a
     * second draw after today's phrases arrive would show the personalized one instead.
     */
    async function visitAndShown(override: Override, random: number): Promise<string> {
      const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(random);
      try {
        await visitAgain(override);
        const { children } = screen.getByTestId('home-greeting').props as { children: string };
        expect(children).not.toBe(personalizedTitle);
        return children;
      } finally {
        randomSpy.mockRestore();
      }
    }

    it('lit les phrases du serveur et met le cache à jour, sans changer la phrase affichée', async () => {
      // Cache d'hier : le premier tirage ne peut prendre qu'une préenregistrée.
      await seedCache(1, personalizedOfEveryPeriod());
      const answered = {
        greetings: personalizedOfEveryPeriod().map((greeting) => ({
          ...greeting,
          title: 'Alors, Lisbonne ?',
          subtitle: 'On regarde les vols ?',
        })),
      };
      const shown = await visitAndShown(
        (request) =>
          request.method === 'GET' && request.path.startsWith('/greetings')
            ? json(answered)
            : undefined,
        0.9,
      );

      await waitFor(() => {
        expect(loadCachedGreetings()?.greetings).toEqual(answered.greetings);
      });
      await act(async () => {
        await Promise.resolve();
      });

      // La phrase affichée est celle du premier tirage, et il n'y a pas eu de second tirage :
      // les phrases du jour, arrivées entre-temps, attendent la prochaine ouverture.
      expect(screen.getByTestId('home-greeting')).toHaveTextContent(shown);
      expect(pickGreetingMock).toHaveBeenCalledTimes(1);
    });

    it('serveur injoignable pendant la mise à jour : rien ne change à l’écran, ni de bandeau', async () => {
      // Cache d'hier : le premier tirage ne peut prendre qu'une préenregistrée.
      await seedCache(1, personalizedOfEveryPeriod());
      const before = JSON.stringify(loadCachedGreetings());
      const shown = await visitAndShown(
        (request) =>
          request.method === 'GET' && request.path.startsWith('/greetings')
            ? Promise.reject(new TypeError('Network request failed'))
            : undefined,
        0.9,
      );

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          expect.stringContaining('/greetings'),
          expect.anything(),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByTestId('home-greeting')).toHaveTextContent(shown);
      expect(pickGreetingMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Murphy fait dodo')).toBeNull();
      expect(JSON.stringify(loadCachedGreetings())).toBe(before);
    });
  });
});
