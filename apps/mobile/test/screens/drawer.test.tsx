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
  fakeStream,
  json,
  serve,
  start,
  delta,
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

/** A host node of the rendered tree, as `toJSON` gives it. */
interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children: (HostNode | string)[] | null;
}

/** Every host node of a rendered tree, depth first. */
function hostNodes(tree: unknown): HostNode[] {
  const found: HostNode[] = [];
  const visit = (node: HostNode | string): void => {
    if (typeof node === 'string') return;
    found.push(node);
    node.children?.forEach(visit);
  };
  [(tree as HostNode | HostNode[] | null) ?? []].flat().forEach(visit);
  return found;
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

  it('s’ouvre en glissant depuis une bande large du bord, pour la navigation par gestes d’Android', async () => {
    startServer();
    await openChat();

    expect(screen.getByTestId('drawer-panel', { includeHiddenElements: true })).toHaveProp(
      'swipeEdgeWidth',
      64,
    );
  });

  it('se ferme en touchant à côté, avec un libellé pour les lecteurs d’écran', async () => {
    startServer();
    await openChat();
    await openMenu();

    await fireEvent.press(screen.getByRole('button', { name: 'Fermer le menu' }));

    expect(screen.queryByTestId('drawer-content')).toBeNull();
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
  });

  it('la discussion n’a qu’un en-tête et un seul ☰ : ni le menu ni la pile n’en ajoutent', async () => {
    startServer();
    await openChat();

    expect(screen.getAllByRole('header')).toHaveLength(1);
    expect(screen.getByRole('header', { name: 'Recettes' })).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: 'Ouvrir le menu' })).toHaveLength(1);
    // The menu's own header would add its toggle button, labelled in English.
    expect(screen.queryByRole('button', { name: /navigation menu/i })).toBeNull();
    // The native header of the root stack is hidden over the menu.
    const nativeHeaders = hostNodes(screen.toJSON()).filter(
      (node) => node.type === 'RNSScreenStackHeaderConfig',
    );
    expect(nativeHeaders.length).toBeGreaterThan(0);
    for (const header of nativeHeaders) expect(header.props['hidden']).toBe(true);
  });

  it('recompte les groupes une fois la liste relue, si le jour a changé entre-temps', async () => {
    let hang = false;
    let answer: (response: Response) => void = () => undefined;
    startServer((request) =>
      hang && request.method === 'GET' && request.path === '/conversations'
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : undefined,
    );
    jest.setSystemTime(new Date('2026-11-29T12:00:00Z'));
    await openChat();
    hang = true;
    await openMenu();
    expect(within(menu()).getByRole('header', { name: "Aujourd'hui" })).toBeOnTheScreen();

    // Minuit passe pendant la lecture de la liste.
    jest.setSystemTime(new Date('2026-11-30T12:00:00Z'));
    await act(async () => {
      answer(json({ conversations: LIST }));
      await Promise.resolve();
    });

    expect(await within(menu()).findByRole('header', { name: 'Hier' })).toBeOnTheScreen();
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

  it('recompte les groupes dès l’ouverture, sans attendre la liste relue', async () => {
    let hang = false;
    let answer: (response: Response) => void = () => undefined;
    startServer((request) =>
      hang && request.method === 'GET' && request.path === '/conversations'
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : undefined,
    );
    jest.setSystemTime(new Date('2026-11-29T12:00:00Z'));
    await openChat();
    hang = true;

    try {
      // Le lendemain : la liste relue n'arrive pas encore.
      jest.setSystemTime(new Date('2026-11-30T12:00:00Z'));
      await openMenu();

      expect(within(menu()).getByRole('header', { name: 'Hier' })).toBeOnTheScreen();
      expect(within(menu()).queryByRole('header', { name: "Aujourd'hui" })).toBeNull();
    } finally {
      // The read is shared by the next ones (`refreshList`): it must end with the test.
      await act(async () => {
        answer(json({ conversations: LIST }));
        await Promise.resolve();
      });
    }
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

  it('le brouillon ne passe pas d’une conversation à l’autre', async () => {
    startServer();
    await openChat();
    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Un brouillon');
    await openMenu();

    await fireEvent.press(menuButton('Vacances'));

    expect(screen).toHavePathname(`/c/${OTHER_CONVERSATION_ID}`);
    expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue('');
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

  describe('appui long sur une conversation', () => {
    /** The panel of actions, once open. */
    function panel(): ReturnType<typeof screen.getByTestId> {
      return screen.getByTestId('conversation-actions-sheet');
    }

    function panelButton(name: string): ReturnType<typeof screen.getByTestId> {
      return within(panel()).getByRole('button', { name });
    }

    /** The server, with renaming and deleting; `hangListAfterDelete` leaves the next list unanswered. */
    function startActionsServer(options: { hangListAfterDelete?: boolean } = {}) {
      let deleted: string | null = null;
      let answerList: (response: Response) => void = () => undefined;
      const requests = startServer((request) => {
        if (request.method === 'PATCH') {
          const { title } = request.body as { title: string };
          const id = request.path.split('/').pop() ?? '';
          return json({ ...conversation(id, title), updatedAt: '2026-11-29T11:00:00.000Z' });
        }
        if (request.method === 'DELETE') {
          deleted = request.path.split('/').pop() ?? '';
          return new Response(null, { status: 204 });
        }
        if (deleted !== null && request.method === 'GET' && request.path === '/conversations') {
          if (options.hangListAfterDelete === true)
            return new Promise<Response>((resolve) => {
              answerList = resolve;
            });
          return json({ conversations: LIST.filter((c) => c.id !== deleted) });
        }
        return undefined;
      });
      return {
        requests,
        /** Ends the list left unanswered: it would be shared by the next reads. */
        endList: async () => {
          await act(async () => {
            answerList(json({ conversations: LIST.filter((c) => c.id !== deleted) }));
            await Promise.resolve();
          });
        },
      };
    }

    it('ouvre le panneau de la conversation, par-dessus le menu', async () => {
      startServer();
      await openChat();
      await openMenu();

      await fireEvent(menuButton('Vacances'), 'longPress');

      expect(within(panel()).getByRole('header', { name: 'Vacances' })).toBeOnTheScreen();
      expect(panelButton('Renommer')).toBeOnTheScreen();
      expect(panelButton('Supprimer')).toBeOnTheScreen();
      // Ni ouverte, ni le menu fermé.
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
      expect(menu()).toBeOnTheScreen();
    });

    it('le retour d’Android ferme le panneau, et laisse le menu ouvert', async () => {
      startServer();
      await openChat();
      await openMenu();
      await fireEvent(menuButton('Vacances'), 'longPress');

      await fireEvent(screen.getByTestId('conversation-actions'), 'requestClose');

      expect(screen.queryByTestId('conversation-actions-sheet')).toBeNull();
      expect(menu()).toBeOnTheScreen();
    });

    it('renommer change le nom dans le menu et ferme le panneau', async () => {
      const { requests } = startActionsServer();
      await openChat();
      await openMenu();
      await fireEvent(menuButton('Vacances'), 'longPress');

      await fireEvent.press(panelButton('Renommer'));
      await fireEvent.changeText(screen.getByLabelText('Nouveau titre'), ' Voyage ');
      await fireEvent.press(panelButton('Enregistrer'));

      expect(await within(menu()).findByRole('button', { name: 'Voyage' })).toBeOnTheScreen();
      expect(within(menu()).queryByRole('button', { name: 'Vacances' })).toBeNull();
      expect(screen.queryByTestId('conversation-actions-sheet')).toBeNull();
      expect(requests.filter((r) => r.method === 'PATCH').map((r) => [r.path, r.body])).toEqual([
        [`/conversations/${OTHER_CONVERSATION_ID}`, { title: 'Voyage' }],
      ]);
    });

    it('supprimer une autre conversation la retire du menu, la discussion ouverte reste', async () => {
      const { requests } = startActionsServer();
      await openChat();
      await openMenu();
      await fireEvent(menuButton('Vacances'), 'longPress');

      await fireEvent.press(panelButton('Supprimer'));
      await fireEvent.press(panelButton('Supprimer'));

      await waitFor(() => {
        expect(within(menu()).queryByRole('button', { name: 'Vacances' })).toBeNull();
      });
      expect(screen.queryByTestId('conversation-actions-sheet')).toBeNull();
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
      expect(countRequests(requests, 'DELETE', `/conversations/${OTHER_CONVERSATION_ID}`)).toBe(1);
    });

    it('supprimer la conversation ouverte revient à « Nouvelle discussion »', async () => {
      // La liste relue après la suppression reste sans réponse : l'écran d'ouverture ne repart pas
      // aussitôt vers une autre conversation.
      const { requests, endList } = startActionsServer({ hangListAfterDelete: true });
      await openChat();
      await openMenu();
      await fireEvent(menuButton('Recettes'), 'longPress');

      try {
        await fireEvent.press(panelButton('Supprimer'));
        await fireEvent.press(panelButton('Supprimer'));

        await waitFor(() => {
          expect(screen).toHavePathname('/');
        });
        expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
        expect(screen.queryByTestId('conversation-actions-sheet')).toBeNull();
        expect(screen.queryByTestId('drawer-content')).toBeNull();
        expect(countRequests(requests, 'DELETE', `/conversations/${CONVERSATION_ID}`)).toBe(1);
        expect(useConversationStore.getState().conversations.map((c) => c.id)).toEqual([
          OTHER_CONVERSATION_ID,
        ]);

        // Le retour d'Android ne rouvre pas la conversation supprimée.
        await pressBack();
        expect(screen).not.toHavePathname(`/c/${CONVERSATION_ID}`);
      } finally {
        await endList();
      }
    });

    it('l’action « Supprimer » d’un lecteur d’écran ouvre le panneau sur la confirmation', async () => {
      startServer();
      await openChat();
      await openMenu();

      await fireEvent(menuButton('Vacances'), 'accessibilityAction', {
        nativeEvent: { actionName: 'delete' },
      });

      expect(
        within(panel()).getByText('Supprimer « Vacances » ? Cette discussion sera effacée.'),
      ).toBeOnTheScreen();
      expect(within(panel()).queryByRole('button', { name: 'Renommer' })).toBeNull();
    });

    it('l’action « Renommer » d’un lecteur d’écran ouvre le panneau sur le champ', async () => {
      startServer();
      await openChat();
      await openMenu();

      await fireEvent(menuButton('Vacances'), 'accessibilityAction', {
        nativeEvent: { actionName: 'rename' },
      });

      expect(screen.getByLabelText('Nouveau titre')).toHaveDisplayValue('Vacances');
    });

    it('le panneau disparaît si la conversation n’est plus dans la liste relue', async () => {
      let gone = false;
      startServer((request) =>
        gone && request.method === 'GET' && request.path === '/conversations'
          ? json({ conversations: LIST.filter((c) => c.id !== OTHER_CONVERSATION_ID) })
          : undefined,
      );
      await openChat();
      await openMenu();
      await fireEvent(menuButton('Vacances'), 'longPress');
      expect(panel()).toBeOnTheScreen();

      // Supprimée ailleurs : la liste relue ne l'a plus.
      gone = true;
      await act(async () => {
        await useConversationStore.getState().refreshList();
      });

      expect(screen.queryByTestId('conversation-actions-sheet')).toBeNull();
      expect(menu()).toBeOnTheScreen();
    });

    it('supprimer la conversation ouverte pendant une réponse arrête la réponse et vide la discussion', async () => {
      const streams: FakeStream[] = [];
      let deleted = false;
      let answerList: (response: Response) => void = () => undefined;
      startServer((request) => {
        if (request.method === 'POST' && request.path.endsWith('/messages')) {
          const stream = fakeStream(request.signal);
          streams.push(stream);
          return stream.response;
        }
        if (request.method === 'DELETE') {
          deleted = true;
          return new Response(null, { status: 204 });
        }
        // The list read after the deletion stays unanswered: the opening screen stays on `/`.
        if (deleted && request.method === 'GET' && request.path === '/conversations')
          return new Promise<Response>((resolve) => {
            answerList = resolve;
          });
        return undefined;
      });
      await openChat();
      await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Des crêpes ?');
      await fireEvent.press(screen.getByRole('button', { name: 'Envoyer' }));
      await waitFor(() => {
        expect(streams).toHaveLength(1);
      });
      const [stream] = streams;
      if (stream === undefined) throw new Error('Flux absent');
      stream.push(start, delta('Voici '));
      await waitFor(() => {
        expect(useMessageStore.getState().replying).toBe(true);
      });
      await openMenu();
      await fireEvent(menuButton('Recettes'), 'longPress');

      try {
        await fireEvent.press(panelButton('Supprimer'));
        await fireEvent.press(panelButton('Supprimer'));

        await waitFor(() => {
          expect(screen).toHavePathname('/');
        });
        expect(stream.aborted()).toBe(true);
        expect(useMessageStore.getState()).toMatchObject({
          conversationId: null,
          keys: [],
          replying: false,
          error: null,
        });
      } finally {
        await act(async () => {
          answerList(json({ conversations: LIST.slice(1) }));
          await Promise.resolve();
        });
      }
    });

    it('lit la conversation ouverte au moment où la suppression aboutit, pas à l’appui', async () => {
      let answerDelete: (response: Response) => void = () => undefined;
      let deleted = false;
      let answerList: (response: Response) => void = () => undefined;
      startServer((request) => {
        if (request.method === 'DELETE')
          return new Promise<Response>((resolve) => {
            answerDelete = (response) => {
              deleted = true;
              resolve(response);
            };
          });
        if (deleted && request.method === 'GET' && request.path === '/conversations')
          return new Promise<Response>((resolve) => {
            answerList = resolve;
          });
        return undefined;
      });
      await openChat();
      await openMenu();
      await fireEvent(menuButton('Vacances'), 'longPress');
      await fireEvent.press(panelButton('Supprimer'));
      await fireEvent.press(panelButton('Supprimer'));

      // Pendant la suppression, « Vacances » devient la conversation ouverte.
      await act(() => {
        router.navigate(`/c/${OTHER_CONVERSATION_ID}`);
      });
      await waitFor(() => {
        expect(useMessageStore.getState().conversationId).toBe(OTHER_CONVERSATION_ID);
      });

      try {
        await act(async () => {
          answerDelete(new Response(null, { status: 204 }));
          await Promise.resolve();
        });

        await waitFor(() => {
          expect(screen).toHavePathname('/');
        });
        expect(useMessageStore.getState().conversationId).toBeNull();
      } finally {
        await act(async () => {
          answerList(json({ conversations: LIST.slice(0, 1) }));
          await Promise.resolve();
        });
      }
    });

    it('un échec de la suppression garde le panneau avec le message, et la discussion', async () => {
      startServer((request) =>
        request.method === 'DELETE'
          ? Promise.reject(new TypeError('Network request failed'))
          : undefined,
      );
      await openChat();
      await openMenu();
      await fireEvent(menuButton('Recettes'), 'longPress');

      await fireEvent.press(panelButton('Supprimer'));
      await fireEvent.press(panelButton('Supprimer'));

      expect(
        await within(panel()).findByText('Murphy fait dodo : impossible de joindre le serveur.'),
      ).toBeOnTheScreen();
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
      expect(menuButton('Recettes')).toBeOnTheScreen();
    });
  });

  it('le retour d’Android ferme d’abord le menu ouvert', async () => {
    startServer();
    await openChat();
    await openMenu();

    expect(await pressBack()).toBe(true);

    expect(screen.queryByTestId('drawer-content')).toBeNull();
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
  });

  it('le retour d’Android sur une discussion ouverte par un lien quitte l’appli, sans passer par l’accueil', async () => {
    const requests = startServer();
    await openChat();
    const lists = countRequests(requests, 'GET', '/conversations');

    // Not handled by the app: Android closes it, instead of showing the opening screen.
    expect(await pressBack()).toBe(false);

    expect(screen.queryByTestId('home-screen')).toBeNull();
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(countRequests(requests, 'GET', '/conversations')).toBe(lists);
  });

  it('le retour d’Android ne revient pas à la conversation précédente : il n’y a qu’un écran de discussion', async () => {
    startServer();
    await openChat();
    await openMenu();
    await fireEvent.press(menuButton('Vacances'));
    expect(screen).toHavePathname(`/c/${OTHER_CONVERSATION_ID}`);

    // Changing conversation changes the parameters of the same screen, not the screen: there is
    // no « Recettes » screen to go back to, and Android closes the app.
    expect(await pressBack()).toBe(false);

    expect(screen).toHavePathname(`/c/${OTHER_CONVERSATION_ID}`);
    expect(screen.queryByTestId('home-screen')).toBeNull();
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
