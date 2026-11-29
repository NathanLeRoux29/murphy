import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { BackHandler } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { colors, MIN_TOUCH, radii } from '../../src/theme';
import {
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  conversation,
  json,
  serve,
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

/** Two conversations: « Recettes », updated last, then « Vacances ». */
const LIST = [
  conversation(CONVERSATION_ID, 'Recettes'),
  { ...conversation(OTHER_CONVERSATION_ID, 'Vacances'), updatedAt: '2026-11-29T09:00:00.000Z' },
];

/**
 * The server: `LIST`, no messages, and a new conversation on creation. `override` answers first;
 * `undefined` falls back to this default.
 */
function startServer(
  override?: (request: Request) => Response | Promise<Response> | undefined,
): Request[] {
  return serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    const answer = override?.(request);
    if (answer !== undefined) return answer;
    if (request.method === 'GET' && request.path === '/conversations')
      return json({ conversations: LIST });
    if (request.method === 'POST' && request.path === '/conversations')
      return json(conversation(NEW_ID, null), 201);
    if (request.method === 'GET' && request.path.endsWith('/messages'))
      return json({ messages: [] });
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
}

function countRequests(requests: Request[], method: string, path: string): number {
  return requests.filter((r) => r.method === method && r.path === path).length;
}

/** Opens the conversation « Recettes », and waits for the list and its messages. */
async function openChat(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
  await waitFor(() => {
    expect(useConversationStore.getState().loaded).toBe(true);
    expect(useMessageStore.getState().loaded).toBe(true);
  });
}

async function openMenu(): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: 'Ouvrir le menu' }));
}

/** The menu, once open: queries do not find it while it is closed. */
function menu(): ReturnType<typeof screen.getByTestId> {
  return screen.getByTestId('drawer-content');
}

function menuButton(name: string): ReturnType<typeof screen.getByTestId> {
  return within(menu()).getByRole('button', { name });
}

type BackListener = Parameters<typeof BackHandler.addEventListener>[1];

/** The listeners the app gave to Android's back button, the latest last. */
const backListeners: BackListener[] = [];

/** Android's back button: the latest listener first; `true` when the app handled it. */
async function pressBack(): Promise<boolean> {
  let handled = false;
  await act(() => {
    const event = { type: 'hardwareBackPress', timeStamp: Date.now() };
    handled = [...backListeners].reverse().some((listener) => listener(event) === true);
  });
  return handled;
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
  backListeners.length = 0;
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_type, listener) => {
    backListeners.push(listener);
    return {
      remove: () => {
        backListeners.splice(backListeners.indexOf(listener), 1);
      },
    };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('menu de côté', () => {
  it('reste fermé à l’ouverture de la discussion', async () => {
    startServer();
    await openChat();

    expect(screen.queryByTestId('drawer-content')).toBeNull();
  });

  it('le bouton ☰ de l’en-tête l’ouvre, avec les conversations', async () => {
    startServer();
    await openChat();

    await openMenu();

    expect(menu()).toBeOnTheScreen();
    expect(menuButton('Recettes')).toBeOnTheScreen();
    expect(menuButton('Vacances')).toBeOnTheScreen();
  });

  it('le bouton ☰ a une zone tactile d’au moins 44 px', async () => {
    startServer();
    await openChat();

    expect(screen.getByRole('button', { name: 'Ouvrir le menu' })).toHaveStyle({
      minWidth: MIN_TOUCH,
      minHeight: MIN_TOUCH,
    });
  });

  it('peint le panneau avec la couleur des surfaces, pas celle du thème de navigation, et l’arrondit', async () => {
    startServer();
    await openChat();

    await openMenu();

    expect(screen.getByTestId('drawer-panel')).toHaveStyle({
      backgroundColor: colors.surface,
      borderTopRightRadius: radii.drawer,
      borderBottomRightRadius: radii.drawer,
      overflow: 'hidden',
    });
  });

  it('relit la liste et la conversation ouverte à chaque ouverture', async () => {
    const requests = startServer();
    await openChat();
    const lists = countRequests(requests, 'GET', '/conversations');
    const messagesPath = `/conversations/${CONVERSATION_ID}/messages`;
    const reads = countRequests(requests, 'GET', messagesPath);

    await openMenu();

    await waitFor(() => {
      expect(countRequests(requests, 'GET', '/conversations')).toBe(lists + 1);
      expect(countRequests(requests, 'GET', messagesPath)).toBe(reads + 1);
    });
  });

  it('montre la liste relue à l’ouverture', async () => {
    let renamed = false;
    startServer((request) =>
      renamed && request.method === 'GET' && request.path === '/conversations'
        ? json({ conversations: [conversation(CONVERSATION_ID, 'Crêpes'), ...LIST.slice(1)] })
        : undefined,
    );
    await openChat();
    renamed = true;

    await openMenu();

    expect(await within(menu()).findByRole('button', { name: 'Crêpes' })).toBeOnTheScreen();
  });

  it('compte « Aujourd’hui » et « Hier » à partir du moment où il s’ouvre', async () => {
    startServer();
    // « Recettes » et « Vacances » ont été mises à jour le 29 novembre au matin.
    jest.setSystemTime(new Date('2026-11-29T12:00:00Z'));
    await openChat();
    await openMenu();
    expect(within(menu()).getByRole('header', { name: "Aujourd'hui" })).toBeOnTheScreen();
    await act(() => {
      router.back();
    });

    // Le lendemain, l'appli est restée ouverte.
    jest.setSystemTime(new Date('2026-11-30T12:00:00Z'));
    await openMenu();

    expect(await within(menu()).findByRole('header', { name: 'Hier' })).toBeOnTheScreen();
    expect(within(menu()).queryByRole('header', { name: "Aujourd'hui" })).toBeNull();
  });

  it('met en évidence la conversation ouverte', async () => {
    startServer();
    await openChat();

    await openMenu();

    expect(menuButton('Recettes')).toBeSelected();
    expect(menuButton('Vacances')).not.toBeSelected();
  });

  it('choisir une conversation l’ouvre et ferme le menu', async () => {
    const requests = startServer();
    await openChat();
    await openMenu();

    await fireEvent.press(menuButton('Vacances'));

    expect(screen).toHavePathname(`/c/${OTHER_CONVERSATION_ID}`);
    expect(screen.queryByTestId('drawer-content')).toBeNull();
    await waitFor(() => {
      expect(useMessageStore.getState().conversationId).toBe(OTHER_CONVERSATION_ID);
    });
    expect(countRequests(requests, 'GET', `/conversations/${OTHER_CONVERSATION_ID}/messages`)).toBe(
      1,
    );

    await openMenu();
    expect(menuButton('Vacances')).toBeSelected();
    expect(menuButton('Recettes')).not.toBeSelected();
  });

  it('choisir la conversation déjà ouverte ferme seulement le menu', async () => {
    startServer();
    await openChat();
    await openMenu();

    await fireEvent.press(menuButton('Recettes'));

    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(screen.queryByTestId('drawer-content')).toBeNull();
  });

  it('« Réglages » ouvre les Réglages et ferme le menu ; le retour revient à la discussion', async () => {
    startServer();
    await openChat();
    await openMenu();

    await fireEvent.press(menuButton('Réglages'));

    expect(screen).toHavePathname('/settings');
    await act(() => {
      router.back();
    });
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(screen.queryByTestId('drawer-content')).toBeNull();
  });

  it('« Nouvelle discussion » crée une conversation, l’ouvre et ferme le menu', async () => {
    const requests = startServer();
    await openChat();
    await openMenu();

    await fireEvent.press(within(menu()).getByTestId('drawer-new-conversation'));

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(countRequests(requests, 'POST', '/conversations')).toBe(1);
    expect(screen.queryByTestId('drawer-content')).toBeNull();
  });

  it('un double appui sur « Nouvelle discussion » ne crée qu’une conversation', async () => {
    let answer: (response: Response) => void = () => undefined;
    const requests = startServer((request) =>
      request.method === 'POST'
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : undefined,
    );
    await openChat();
    await openMenu();

    const button = within(menu()).getByTestId('drawer-new-conversation');
    await fireEvent.press(button);
    await fireEvent.press(button);
    await act(async () => {
      answer(json(conversation(NEW_ID, null), 201));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(countRequests(requests, 'POST', '/conversations')).toBe(1);
  });

  it('après un échec de la création, « Nouvelle discussion » peut être réessayé', async () => {
    let fail = true;
    const requests = startServer((request) => {
      if (request.method !== 'POST') return undefined;
      if (!fail) return json(conversation(NEW_ID, null), 201);
      fail = false;
      return Promise.reject(new TypeError('Network request failed'));
    });
    await openChat();
    await openMenu();
    const button = within(menu()).getByTestId('drawer-new-conversation');

    await fireEvent.press(button);
    await waitFor(() => {
      expect(useConversationStore.getState().connectivity).toBe('offline');
    });
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);

    await fireEvent.press(within(menu()).getByTestId('drawer-new-conversation'));
    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(countRequests(requests, 'POST', '/conversations')).toBe(2);
  });

  it('le retour d’Android ferme d’abord le menu ouvert', async () => {
    startServer();
    await openChat();
    await openMenu();

    expect(await pressBack()).toBe(true);

    expect(screen.queryByTestId('drawer-content')).toBeNull();
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
  });

  it('le retour d’Android suit l’historique : sans écran visité avant, il quitte l’appli', async () => {
    const requests = startServer();
    await openChat();
    const lists = countRequests(requests, 'GET', '/conversations');

    // Not handled by the app: Android closes it, instead of showing the opening screen.
    expect(await pressBack()).toBe(false);

    expect(screen.queryByTestId('home-screen')).toBeNull();
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(countRequests(requests, 'GET', '/conversations')).toBe(lists);
  });

  it('le retour d’Android revient à l’écran visité juste avant, même au-delà de l’accueil', async () => {
    // The server cannot list the conversations: the opening screen stays on screen.
    startServer((request) =>
      request.method === 'GET' && request.path === '/conversations'
        ? Promise.reject(new TypeError('Network request failed'))
        : undefined,
    );
    await renderRouter('./src/app');
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeOnTheScreen();
    await act(() => {
      router.navigate(`/c/${CONVERSATION_ID}`);
    });
    await act(() => {
      router.navigate('/');
    });
    expect(screen).toHavePathname('/');

    expect(await pressBack()).toBe(true);

    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
  });

  it('hors d’une conversation, aucune n’est mise en évidence', async () => {
    // The opening screen stays on screen while the list is read.
    let answer: (response: Response) => void = () => undefined;
    startServer((request) =>
      request.method === 'GET' && request.path === '/conversations'
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : undefined,
    );
    useConversationStore.setState({ conversations: LIST });
    await renderRouter('./src/app');
    expect(screen).toHavePathname('/');

    const rows = within(
      screen.getByTestId('drawer-content', { includeHiddenElements: true }),
    ).getAllByRole('button', { includeHiddenElements: true });
    expect(rows.length).toBeGreaterThan(2);
    for (const row of rows) expect(row).not.toBeSelected();

    await act(async () => {
      answer(json({ conversations: [] }));
      await Promise.resolve();
    });
  });
});
