import { MAX_MESSAGE_LENGTH } from '@murphy/shared';
import * as Clipboard from 'expo-clipboard';
import { Directory, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import {
  AppState,
  DeviceEventEmitter,
  StyleSheet,
  type AppStateStatus,
  type TextStyle,
} from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { ACTION_POLL_MS, useMessageStore } from '../../src/state/messages';
import { useVoiceStore } from '../../src/state/voice';
import { useSpeechStore } from '../../src/voice/speech';
import { colors, fontFamily, spacing } from '../../src/theme';
import {
  ACTION_ID,
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  conversation,
  createdIssue,
  delta,
  issueAction,
  done,
  envelope,
  fakeStream,
  json,
  listCard,
  listId,
  message,
  serve,
  source,
  sourcesEvent,
  start,
  toolResult,
  toolStart,
  type FakeStream,
  type Request,
} from '../fakeServer';
import { lastRecorder, resetExpoAudio } from '../expoAudioStandIn';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));
// Un téléphone avec une barre d'état et une barre de gestes : les marges doivent être appliquées.
const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

/** How many screens currently keep the phone awake. */
let keptAwake = 0;
/** The arguments of each `useKeepAwake` call. */
const keepAwakeCalls: unknown[][] = [];
jest.mock('expo-keep-awake', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useKeepAwake: (...args: unknown[]) => {
      keepAwakeCalls.push(args);
      useEffect(() => {
        keptAwake += 1;
        return () => {
          keptAwake -= 1;
        };
      }, []);
    },
  };
});

const fetchMock = jest.mocked(appFetch);
const NEWER_ID = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
const MESSAGES_PATH = `/conversations/${CONVERSATION_ID}/messages`;

const history = [
  message('user', 'Une recette de crêpes ?'),
  message('assistant', 'Il faut de la **farine** et des œufs.'),
];

/** The second conversation, updated before the first one: the server lists it second. */
const olderUntitled = {
  ...conversation(OTHER_CONVERSATION_ID, null),
  updatedAt: '2026-11-29T09:00:00.000Z',
};

interface Server {
  requests: Request[];
  streams: FakeStream[];
}

/**
 * The server: two conversations, `history` in the first. Each send opens a stream fed by the
 * test. `override` answers first; `undefined` falls back to this default.
 */
function startServer(
  override?: (request: Request) => Response | Promise<Response> | undefined,
): Server {
  const streams: FakeStream[] = [];
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    const answer = override?.(request);
    if (answer !== undefined) return answer;
    if (request.method === 'GET' && request.path === '/conversations')
      return json({ conversations: [conversation(CONVERSATION_ID), olderUntitled] });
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
  });
  return { requests, streams };
}

async function openChat(id = CONVERSATION_ID): Promise<void> {
  await renderRouter('./src/app', { initialUrl: `/c/${id}` });
}

async function waitForHistory(): Promise<void> {
  expect(await screen.findByText('Une recette de crêpes ?')).toBeOnTheScreen();
}

async function typeMessage(text: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), text);
}

async function press(label: string): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: label }));
}

/** Opens Réglages from the side menu, as the user does. */
async function openSettings(): Promise<void> {
  await press('Ouvrir le menu');
  await press('Réglages');
}

/** Types and sends `text`, then waits for the server stream. */
async function send(server: Server, text = 'Et des gaufres ?'): Promise<FakeStream> {
  const count = server.streams.length;
  await typeMessage(text);
  await press('Envoyer');
  await waitFor(() => {
    expect(server.streams).toHaveLength(count + 1);
  });
  const stream = server.streams[count];
  if (stream === undefined) throw new Error('Flux absent');
  return stream;
}

/** The keyboard events, sent on both platforms (iOS listens to `will`, Android to `did`). */
async function emitKeyboard(name: 'Show' | 'Hide', screenY: number, height: number) {
  const event = {
    duration: 0,
    easing: 'keyboard',
    endCoordinates: { screenX: 0, screenY, width: 400, height },
    startCoordinates: { screenX: 0, screenY: screenY + height, width: 400, height },
    isEventFromThisApp: true,
  };
  await act(async () => {
    DeviceEventEmitter.emit(`keyboardWill${name}`, event);
    DeviceEventEmitter.emit(`keyboardDid${name}`, event);
    await Promise.resolve();
  });
}

/** Lays the screen out over the whole display, then opens a keyboard over its bottom part. */
async function showKeyboard({
  screenHeight,
  keyboardHeight,
}: {
  screenHeight: number;
  keyboardHeight: number;
}) {
  await fireEvent(screen.getByTestId('chat-screen'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: screenHeight } },
    persist: () => undefined,
  });
  await emitKeyboard('Show', screenHeight - keyboardHeight, keyboardHeight);
}

async function hideKeyboard() {
  await emitKeyboard('Hide', 800, 0);
}

function header(): ReturnType<typeof screen.getByTestId> {
  return screen.getByTestId('chat-header');
}

function countRequests(server: Server, method: string, path: string): number {
  return server.requests.filter((r) => r.method === method && r.path === path).length;
}

/** How many Réglages screens are mounted: the stack keeps every screen of its history. */
function settingsInHistory(): number {
  return screen.queryAllByTestId('settings-screen', { includeHiddenElements: true }).length;
}

/** The listeners the app gave to `AppState`: the tests send them the changes of state. */
const appStateListeners = new Set<(state: AppStateStatus) => void>();

/** The phone puts the app in the background, then brings it back. */
async function backToForeground(): Promise<void> {
  await act(async () => {
    for (const listener of appStateListeners) listener('background');
    for (const listener of appStateListeners) listener('active');
    await Promise.resolve();
  });
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({ settings: undefined });
  fetchMock.mockReset();
  // Comme au lancement de l'appli : aucune conversation ouverte (le store survit aux tests).
  useMessageStore.setState({ conversationId: null, loaded: false });
  useConversationStore.setState({
    conversations: [],
    loaded: false,
    error: null,
    redirect: null,
    connectivity: 'online',
  });
  jest.mocked(Clipboard.setStringAsync).mockClear();
  appStateListeners.clear();
  // React Native's mock of AppState gives a function here: the app is in the foreground.
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListeners.add(listener);
    return {
      remove: () => {
        appStateListeners.delete(listener);
      },
    };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  useVoiceStore.setState({ status: null });
});

describe('conversation chargée', () => {
  it('quitter la discussion arrête la lecture à voix haute et efface son message (#414)', async () => {
    startServer();
    await openChat();
    await waitForHistory();
    useSpeechStore.setState({ reading: 'a1', notice: null });
    const stop = jest.spyOn(useSpeechStore.getState(), 'stop');
    const clearNotice = jest.spyOn(useSpeechStore.getState(), 'clearNotice');

    // Nouvelle discussion : l’écran de la discussion reste monté sous le menu, hors de vue.
    await act(() => {
      router.navigate('/');
    });
    await waitFor(() => {
      expect(screen).toHavePathname('/');
    });

    expect(stop).toHaveBeenCalled();
    expect(clearNotice).toHaveBeenCalled();
  });

  it('relit l’état de la voix à l’ouverture, sans attendre la réponse (#413)', async () => {
    startServer((request) =>
      request.path === '/voice' ? new Promise<Response>(() => undefined) : undefined,
    );
    const refresh = jest.spyOn(useVoiceStore.getState(), 'refresh');

    await openChat();
    await waitForHistory();

    expect(refresh).toHaveBeenCalledWith();
  });

  it('Réglages ouverts en pleine dictée : le micro s’arrête, rien n’est envoyé (#413)', async () => {
    resetExpoAudio();
    const server = startServer((request) =>
      request.path === '/voice' ? new Promise<Response>(() => undefined) : undefined,
    );
    await openChat();
    await waitForHistory();
    await act(async () => {
      useVoiceStore.setState({
        status: {
          transcription: { ready: true, model: 'whisper-small' },
          speech: { ready: false, model: null, voices: [], voice: null },
        },
      });
      await Promise.resolve();
    });
    await press('Dicter un message');
    expect(await screen.findByRole('button', { name: 'Terminer la dictée' })).toBeOnTheScreen();
    expect(lastRecorder().isRecording).toBe(true);

    await openSettings();

    await waitFor(() => {
      expect(lastRecorder().isRecording).toBe(false);
    });
    expect(countRequests(server, 'POST', '/voice/transcriptions')).toBe(0);
  });

  it('ouvrir le menu de côté en pleine dictée arrête le micro, sans rien envoyer (#413)', async () => {
    resetExpoAudio();
    const server = startServer((request) =>
      request.path === '/voice' ? new Promise<Response>(() => undefined) : undefined,
    );
    await openChat();
    await waitForHistory();
    await act(async () => {
      useVoiceStore.setState({
        status: {
          transcription: { ready: true, model: 'whisper-small' },
          speech: { ready: false, model: null, voices: [], voice: null },
        },
      });
      await Promise.resolve();
    });
    await press('Dicter un message');
    expect(await screen.findByRole('button', { name: 'Terminer la dictée' })).toBeOnTheScreen();

    // La discussion garde le focus sous le menu : c'est son ouverture qui compte.
    await press('Ouvrir le menu');

    await waitFor(() => {
      expect(lastRecorder().isRecording).toBe(false);
    });
    expect(countRequests(server, 'POST', '/voice/transcriptions')).toBe(0);
  });

  it('ouvrir le menu de côté arrête la lecture à voix haute (#414)', async () => {
    startServer();
    await openChat();
    await waitForHistory();
    useSpeechStore.setState({ reading: 'a1', notice: null });
    const stop = jest.spyOn(useSpeechStore.getState(), 'stop');

    await press('Ouvrir le menu');

    await waitFor(() => {
      expect(stop).toHaveBeenCalled();
    });
  });

  it('affiche les messages dans l’ordre, l’utilisateur à droite et Murphy en Markdown', async () => {
    startServer();

    await openChat();
    await waitForHistory();

    const user = screen.getByTestId('user-message');
    const reply = screen.getByTestId('assistant-message');
    expect(user).toHaveTextContent('Une recette de crêpes ?');
    expect(user).toHaveStyle({ alignSelf: 'flex-end' });
    expect(within(reply).getByText('Murphy')).toBeOnTheScreen();
    const bold = within(reply).getByText('farine');
    expect(StyleSheet.flatten(bold.props['style'] as TextStyle)).toMatchObject({
      fontFamily: fontFamily.bold,
    });
    // FlashList place ses cellules par position : l'ordre de l'arbre rendu n'est pas celui de
    // l'écran. L'ordre affiché est celui des clés que reçoit la liste : la question, puis la réponse.
    const { keys, messages } = useMessageStore.getState();
    expect(keys.map((key) => messages[key]?.content)).toEqual(history.map((m) => m.content));
  });

  it('rouverte, montre les photos de l’historique ; toucher une vignette l’ouvre en grand', async () => {
    const photos = [
      { id: '00000000-0000-4000-8000-0000000000d1', width: 1600, height: 1200 },
      { id: '00000000-0000-4000-8000-0000000000d2', width: 1200, height: 1600 },
    ];
    const server = startServer((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({
            messages: [
              { ...message('user', 'Lequel a le moins de sucre ?'), photos },
              message('assistant', 'Le muesli.'),
            ],
          })
        : undefined,
    );

    await openChat();
    expect(await screen.findByText('Lequel a le moins de sucre ?')).toBeOnTheScreen();

    const bubble = screen.getByTestId('user-message');
    expect(within(bubble).getByTestId('photo-image-0').props).toMatchObject({
      source: {
        uri: `${TEST_SETTINGS.serverUrl}/photos/${photos[0]?.id ?? ''}`,
        headers: { Authorization: `Bearer ${TEST_SETTINGS.accessToken}` },
      },
    });
    await fireEvent.press(
      within(bubble).getByRole('button', { name: 'Photo 2 sur 2, la voir en grand' }),
    );
    expect(await screen.findByText('2/2')).toBeOnTheScreen();
    // Une photo se charge par l'Image de React Native, jamais par l'appli elle-même.
    expect(server.requests.some((request) => request.path.startsWith('/photos/'))).toBe(false);
  });

  it('montre le titre de la conversation dans l’en-tête', async () => {
    startServer();

    await openChat();

    expect(await within(header()).findByText('Recettes')).toBeOnTheScreen();
  });

  it('montre « Nouvelle discussion » tant que la conversation n’a pas de titre', async () => {
    startServer();

    await openChat(OTHER_CONVERSATION_ID);

    await waitFor(() => {
      expect(within(header()).getByText('Nouvelle discussion')).toBeOnTheScreen();
    });
  });

  it('l’en-tête montre le menu puis le titre ; les Réglages s’ouvrent depuis le menu', async () => {
    startServer();
    await openChat();
    await waitForHistory();

    const buttons = within(header()).getAllByRole('button');
    // Le menu de côté à gauche, les outils à droite (#276).
    expect(buttons.map((button) => button.props['accessibilityLabel'] as unknown)).toEqual([
      'Ouvrir le menu',
      'Ouvrir les outils',
    ]);
    // Les icônes sont dessinées (Lucide), pour l'œil seulement.
    expect(
      within(header()).getByTestId('menu-icon', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
    expect(
      within(header()).getByTestId('tools-icon', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
    await openSettings();

    expect(screen).toHavePathname('/settings');
  });

  it('laisse la place de la barre d’état en haut et de la barre de gestes sous la saisie', async () => {
    startServer();
    await openChat();
    await waitForHistory();

    expect(header()).toHaveStyle({ paddingTop: INSETS.top });
    expect(screen.getByTestId('composer-area')).toHaveStyle({
      paddingBottom: INSETS.bottom + spacing[2],
    });
  });

  it('pousse le contenu au-dessus du clavier (KeyboardAvoidingView en « padding »)', async () => {
    startServer();
    await openChat();
    await waitForHistory();

    await showKeyboard({ screenHeight: 800, keyboardHeight: 300 });

    // En « padding », la marge basse de l'écran vaut la part de l'écran couverte par le clavier.
    expect(screen.getByTestId('chat-screen')).toHaveStyle({ paddingBottom: 300 });
  });

  it('retire la marge de la barre de gestes tant que le clavier est ouvert', async () => {
    startServer();
    await openChat();
    await waitForHistory();

    await showKeyboard({ screenHeight: 800, keyboardHeight: 300 });

    // Le clavier couvre déjà la barre de gestes : la saisie se pose juste au-dessus de lui.
    expect(screen.getByTestId('composer-area')).toHaveStyle({ paddingBottom: spacing[2] });
    await hideKeyboard();
    expect(screen.getByTestId('composer-area')).toHaveStyle({
      paddingBottom: INSETS.bottom + spacing[2],
    });
  });

  it('peint l’écran aux couleurs du thème', async () => {
    startServer();
    await openChat();
    await waitForHistory();

    expect(screen.getByTestId('chat-screen')).toHaveStyle({ backgroundColor: colors.background });
  });

  it('hors ligne, laisse le bandeau seul le dire, et se recharge après son « Réessayer »', async () => {
    let offline = true;
    startServer((request) => {
      if (offline) return Promise.reject(new TypeError('Network request failed'));
      return request.path === '/health' ? json({ status: 'ok', model: 'glm-5' }) : undefined;
    });
    await openChat();
    expect(await screen.findByTestId('offline-banner')).toBeOnTheScreen();
    expect(useMessageStore.getState().errorKind).toBe('offline');
    // Ni la ligne d'erreur ni le « Réessayer » de l'écran : le même message deux fois.
    expect(screen.queryByTestId('chat-error')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    offline = false;

    await press('Réessayer de joindre le serveur');

    await waitForHistory();
    expect(screen.queryByTestId('offline-banner')).toBeNull();
  });

  it('remontre la ligne et « Réessayer » si un autre appel réussit avant le chargement', async () => {
    startServer(() => Promise.reject(new TypeError('Network request failed')));
    await openChat();
    expect(await screen.findByTestId('offline-banner')).toBeOnTheScreen();

    await act(() => {
      useConversationStore.getState().reportSuccess();
    });

    expect(screen.getByTestId('chat-error')).toHaveTextContent(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeOnTheScreen();
  });

  it('hors ligne, garde la ligne d’une erreur venue d’ailleurs que du réseau', async () => {
    startServer((request) =>
      request.path === MESSAGES_PATH
        ? envelope(500, 'internal', 'Erreur interne du serveur.')
        : undefined,
    );
    await openChat();
    expect(await screen.findByTestId('chat-error')).toHaveTextContent('Erreur interne du serveur.');

    await act(() => {
      useConversationStore.getState().reportFailure({ kind: 'offline' }, null);
    });

    expect(screen.getByTestId('offline-banner')).toBeOnTheScreen();
    expect(screen.getByTestId('chat-error')).toHaveTextContent('Erreur interne du serveur.');
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeOnTheScreen();
  });

  it('propose de réessayer quand la conversation ne se charge pas pour une autre raison', async () => {
    let failing = true;
    startServer((request) =>
      failing && request.path === MESSAGES_PATH
        ? envelope(500, 'internal', 'Erreur interne du serveur.')
        : undefined,
    );
    await openChat();
    expect(await screen.findByTestId('chat-error')).toHaveTextContent('Erreur interne du serveur.');
    failing = false;

    await press('Réessayer');

    await waitForHistory();
    expect(screen.queryByTestId('chat-error')).toBeNull();
  });
});

describe('envoi', () => {
  it('affiche le message, puis la réponse au fil des deltas, puis le titre', async () => {
    const server = startServer();
    await openChat(OTHER_CONVERSATION_ID);
    await waitFor(() => {
      expect(within(header()).getByText('Nouvelle discussion')).toBeOnTheScreen();
    });

    const stream = await send(server, '  Et des gaufres ?  ');

    expect(await screen.findByText('Et des gaufres ?')).toBeOnTheScreen();
    expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue('');
    stream.push(start, delta('Il faut '), delta('du **sucre**.'));
    expect(await screen.findByText('sucre')).toBeOnTheScreen();
    const lists = countRequests(server, 'GET', '/conversations');
    stream.push(done, { type: 'title', title: 'Gaufres' });
    stream.close();
    expect(await within(header()).findByText('Gaufres')).toBeOnTheScreen();
    // Le titre renomme la conversation dans la liste, sans la relire.
    expect(
      useConversationStore.getState().conversations.find((c) => c.id === OTHER_CONVERSATION_ID)
        ?.title,
    ).toBe('Gaufres');
    expect(countRequests(server, 'GET', '/conversations')).toBe(lists);
  });

  it('une réponse qui cite une source : la pastille ne montre que la source citée, renumérotée', async () => {
    const server = startServer();
    await openChat(OTHER_CONVERSATION_ID);
    await waitFor(() => {
      expect(within(header()).getByText('Nouvelle discussion')).toBeOnTheScreen();
    });

    const stream = await send(server, 'Cherche une recette de crêpes');
    stream.push(
      start,
      sourcesEvent(
        source(1, 'recettes.exemple.test', 'Recette fictive des crêpes'),
        source(2, 'villefictive.exemple.test', 'Les crêpes de Villefictive'),
      ),
      delta('À Villefictive, on la mange au beurre salé [2].'),
      done,
    );
    stream.close();

    // Le `[2]` du modèle s'affiche 1, le numéro de la seule source citée.
    expect(
      await screen.findByRole('button', { name: 'Source 1 : villefictive.exemple.test' }),
    ).toHaveTextContent('1', { exact: true });
    await fireEvent.press(await screen.findByRole('button', { name: '1 source' }));
    expect(screen.getByText('Les crêpes de Villefictive')).toBeOnTheScreen();
    expect(screen.queryByText('Recette fictive des crêpes')).toBeNull();
  });

  it('pendant les outils, la ligne d’état ; après la réponse, « 3 étapes » à côté de la pastille', async () => {
    const server = startServer();
    await openChat(OTHER_CONVERSATION_ID);
    await waitFor(() => {
      expect(within(header()).getByText('Nouvelle discussion')).toBeOnTheScreen();
    });

    const stream = await send(server, 'Cherche une recette de crêpes');
    // La date et l'heure, trop rapide, ne prend pas la ligne d'état.
    stream.push(start, toolStart(9, 'regarde la date et l’heure', 'datetime'));
    stream.push(toolResult(9, undefined, { tool: 'datetime', state: 'done' }));
    stream.push(toolStart(1, 'cherche « crêpes » sur internet', 'web_search'));
    expect(
      await screen.findByText('Murphy cherche « crêpes » sur internet… · étape 2'),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/date et l’heure/)).toBeNull();
    expect(screen.getByTestId('murphy-travaille', { includeHiddenElements: true })).toBeTruthy();
    // Un accessoire de recherche.
    expect(
      screen.getByTestId(/^murphy-accessory-(magnifier|binoculars)$/, {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();

    stream.push(toolResult(1), toolStart(2, 'lit la page recettes.exemple.test'));
    expect(
      await screen.findByText('Murphy lit la page recettes.exemple.test… · étape 3'),
    ).toBeOnTheScreen();

    stream.push(
      toolResult(2, 'a lu la page recettes.exemple.test'),
      sourcesEvent(source(1, 'recettes.exemple.test', 'Recette fictive des crêpes')),
      delta('Du beurre [1].'),
      done,
    );
    stream.close();

    const steps = await screen.findByRole('button', { name: '3 étapes de Murphy' });
    expect(within(screen.getByTestId('sources-row')).getByTestId('steps-button')).toBe(steps);
    expect(screen.queryByText(/^Murphy lit/)).toBeNull();
    await fireEvent.press(steps);
    expect(screen.getByText('A lu la page recettes.exemple.test')).toBeOnTheScreen();
  });

  it('Murphy réfléchit de l’envoi au premier delta, puis il écrit', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();

    const stream = await send(server);

    expect(await screen.findByLabelText('Murphy réfléchit')).toBeOnTheScreen();
    expect(
      screen.getByTestId('murphy-reflechit', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
    stream.push(start);
    expect(screen.getByLabelText('Murphy réfléchit')).toBeOnTheScreen();
    stream.push(delta('Oui.'));
    expect(await screen.findByText('Oui.')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
    // La réponse de l'historique reste contente ; la nouvelle écrit encore son texte (#261).
    expect(
      within(screen.getByTestId('message-list')).getAllByTestId('murphy-content', {
        includeHiddenElements: true,
      }),
    ).toHaveLength(1);
    expect(screen.queryByTestId('murphy-ecrit', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.queryByTestId('murphy-reflechit', { includeHiddenElements: true })).toBeNull();
  });

  it('réactive l’envoi dès « done », avant le titre et la fin du flux', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    const stream = await send(server);
    expect(screen.getByRole('button', { name: 'Arrêter la réponse' })).toBeOnTheScreen();

    stream.push(start, delta('Oui.'), done);

    expect(await screen.findByRole('button', { name: 'Envoyer' })).toBeOnTheScreen();
    expect(stream.aborted()).toBe(false);
    await typeMessage('La suite');
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeEnabled();
  });

  it('stop : le texte partiel reste affiché', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    const stream = await send(server);
    stream.push(start, delta('Il faut du lait'));
    expect(await screen.findByText('Il faut du lait')).toBeOnTheScreen();

    await press('Arrêter la réponse');

    expect(stream.aborted()).toBe(true);
    expect(screen.getByText('Il faut du lait')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeOnTheScreen();
  });

  it.each([
    ['vide', ''],
    ['trop long', 'a'.repeat(MAX_MESSAGE_LENGTH + 1)],
  ])('l’envoi est désactivé quand le texte est %s', async (_case, text) => {
    const server = startServer();
    await openChat();
    await waitForHistory();

    await typeMessage(text);

    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
    await press('Envoyer');
    expect(server.requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('garde l’écran allumé pendant la réponse, jusqu’à « done »', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    expect(keptAwake).toBe(0);

    const stream = await send(server);
    expect(keptAwake).toBe(1);
    // Le rejet éventuel de la désactivation est ignoré : aucun rejet de promesse non géré.
    expect(keepAwakeCalls.at(-1)).toEqual([undefined, { suppressDeactivateWarnings: true }]);
    stream.push(start, delta('Oui.'), done);

    await waitFor(() => {
      expect(keptAwake).toBe(0);
    });
  });
});

describe('copie', () => {
  it('un appui long copie le texte de la réponse et affiche « Copié »', async () => {
    startServer();
    await openChat();
    await waitForHistory();

    await fireEvent(screen.getByTestId('assistant-message'), 'longPress');

    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('Il faut de la **farine** et des œufs.');
    expect(await screen.findByText('Copié')).toBeOnTheScreen();
  });

  it('un appui long copie aussi un message de l’utilisateur', async () => {
    startServer();
    await openChat();
    await waitForHistory();

    await fireEvent(screen.getByTestId('user-message'), 'longPress');

    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('Une recette de crêpes ?');
  });

  it('« Copié » disparaît après un instant', async () => {
    startServer();
    await openChat();
    await waitForHistory();
    jest.useFakeTimers();
    await fireEvent(screen.getByTestId('user-message'), 'longPress');
    expect(await screen.findByText('Copié')).toBeOnTheScreen();

    await act(() => {
      jest.advanceTimersByTime(1_499);
    });
    expect(screen.getByText('Copié')).toBeOnTheScreen();
    await act(() => {
      jest.advanceTimersByTime(1);
    });

    expect(screen.queryByText('Copié')).toBeNull();
  });

  it('annule la minuterie de « Copié » quand l’écran est démonté', async () => {
    startServer();
    await openChat();
    await waitForHistory();
    const setTimeoutSpy = jest.spyOn(globalThis, 'setTimeout');
    const clearTimeoutSpy = jest.spyOn(globalThis, 'clearTimeout');
    await fireEvent(screen.getByTestId('user-message'), 'longPress');
    expect(await screen.findByText('Copié')).toBeOnTheScreen();
    const index = setTimeoutSpy.mock.calls.findIndex(([, ms]) => ms === 1_500);
    const handle: unknown = setTimeoutSpy.mock.results[index]?.value;
    expect(handle).toBeDefined();

    await screen.unmount();

    expect(clearTimeoutSpy).toHaveBeenCalledWith(handle);
    setTimeoutSpy.mockRestore();
    clearTimeoutSpy.mockRestore();
  });

  it('n’affiche pas « Copié » si la copie échoue', async () => {
    jest.mocked(Clipboard.setStringAsync).mockRejectedValueOnce(new Error('presse-papiers'));
    startServer();
    await openChat();
    await waitForHistory();

    await fireEvent(screen.getByTestId('user-message'), 'longPress');
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByText('Copié')).toBeNull();
  });
});

describe('message non envoyé', () => {
  it('affiche « Non envoyé · Réessayer », et « Réessayer » renvoie le même texte une seule fois', async () => {
    let posts = 0;
    const server = startServer((request) => {
      if (request.method !== 'POST') return undefined;
      posts += 1;
      return posts === 1 ? envelope(500, 'internal', 'Erreur interne du serveur.') : undefined;
    });
    await openChat();
    await waitForHistory();
    await typeMessage('Et des gaufres ?');
    await press('Envoyer');

    expect(await screen.findByText('Non envoyé ·')).toBeOnTheScreen();
    await press('Réessayer l’envoi');

    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    const bodies = server.requests.filter((r) => r.method === 'POST').map((r) => r.body);
    expect(bodies).toEqual([{ content: 'Et des gaufres ?' }, { content: 'Et des gaufres ?' }]);
    expect(screen.queryByText('Non envoyé ·')).toBeNull();
    expect(screen.getAllByText('Et des gaufres ?')).toHaveLength(1);
    server.streams[0]?.push(start, delta('Oui.'), done);
    expect(await screen.findByText('Oui.')).toBeOnTheScreen();
  });
});

describe('message en attente hors connexion (#463 D)', () => {
  const offline = () => Promise.reject(new TypeError('Network request failed'));

  beforeEach(() => {
    const folder = new Directory(Paths.document, 'chat-waiting');
    if (folder.exists) folder.delete();
  });

  /** The server, its network cut at will. */
  function cutServer() {
    const network = { online: true };
    const server = startServer(() => (network.online ? undefined : offline()));
    return { server, network };
  }

  async function writeOffline(network: { online: boolean }, text: string): Promise<void> {
    network.online = false;
    await typeMessage(text);
    await press('Envoyer');
    expect(await screen.findByText('En attente · partira au retour du réseau')).toBeOnTheScreen();
  }

  it('sans réseau : « En attente · partira au retour du réseau », sans « Réessayer »', async () => {
    const { network } = cutServer();
    await openChat();
    await waitForHistory();

    await writeOffline(network, 'J’ai mal au genou');

    expect(screen.getByText('J’ai mal au genou')).toBeOnTheScreen();
    expect(screen.queryByText('Non envoyé ·')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Réessayer l’envoi' })).toBeNull();
  });

  it('toucher le message propose « Annuler l’envoi », qui le retire', async () => {
    const { network } = cutServer();
    await openChat();
    await waitForHistory();
    await writeOffline(network, 'J’ai mal au genou');

    await fireEvent.press(screen.getByText('J’ai mal au genou'));
    await press('Annuler l’envoi');

    expect(screen.queryByText('J’ai mal au genou')).toBeNull();
    expect(screen.queryByText('En attente · partira au retour du réseau')).toBeNull();
  });

  it('le réseau revenu, il part tout seul et Murphy répond', async () => {
    const { server, network } = cutServer();
    await openChat();
    await waitForHistory();
    await writeOffline(network, 'J’ai mal au genou');

    network.online = true;
    await act(() => {
      useConversationStore.getState().reportSuccess();
    });

    await waitFor(() => {
      expect(server.streams).toHaveLength(1);
    });
    server.streams[0]?.push(start, delta('Je note.'), done);
    expect(await screen.findByText('Je note.')).toBeOnTheScreen();
    expect(screen.queryByText('En attente · partira au retour du réseau')).toBeNull();
  });
});

describe('erreurs', () => {
  it('une erreur du flux affiche son message sur une ligne', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    const stream = await send(server);

    stream.push(start, {
      type: 'error',
      code: 'llm_timeout',
      message: 'Murphy ne répond pas. Réessaie.',
    });

    const line = await screen.findByTestId('chat-error');
    expect(line).toHaveTextContent('Murphy ne répond pas. Réessaie.');
    expect(line.props).toMatchObject({ numberOfLines: 1 });
    expect(line).toHaveStyle({ color: colors.danger });
    // Le « Réessayer » du chargement n'apparaît pas : la réponse porte le sien.
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Réessayer la réponse' })).toBeOnTheScreen();
  });

  it('« unauthorized » ouvre les Réglages avec « Code d’accès incorrect. »', async () => {
    const server = startServer((request) =>
      request.method === 'POST'
        ? envelope(401, 'unauthorized', "Code d'accès incorrect.")
        : undefined,
    );
    await openChat();
    await waitForHistory();

    await typeMessage('Bonjour');
    await press('Envoyer');

    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });
    expect(screen.getByTestId('connection-result')).toHaveTextContent("Code d'accès incorrect.");
    expect(server.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('« not_found » recharge la liste et revient à Nouvelle discussion', async () => {
    let deleted = false;
    const server = startServer((request) => {
      if (!deleted) return undefined;
      if (request.path === MESSAGES_PATH || request.method === 'POST')
        return envelope(404, 'not_found', 'Conversation introuvable.');
      if (request.path === '/conversations')
        return json({ conversations: [conversation(OTHER_CONVERSATION_ID, 'Autre')] });
      return undefined;
    });
    await openChat();
    await waitForHistory();
    deleted = true;

    await typeMessage('Bonjour');
    await press('Envoyer');

    await waitFor(() => {
      expect(screen).toHavePathname('/');
    });
    expect(screen.getByTestId('home-greeting')).toBeOnTheScreen();
    const lists = server.requests.filter((r) => r.method === 'GET' && r.path === '/conversations');
    expect(lists.length).toBeGreaterThanOrEqual(2);
  });

  it('« not_found » à l’ouverture mène aussi à Nouvelle discussion', async () => {
    // La conversation a été supprimée ailleurs : elle n'est plus dans la liste.
    startServer((request) => {
      if (request.path === MESSAGES_PATH)
        return envelope(404, 'not_found', 'Conversation introuvable.');
      if (request.path === '/conversations')
        return json({ conversations: [conversation(OTHER_CONVERSATION_ID, 'Autre')] });
      return undefined;
    });

    await openChat();

    await waitFor(() => {
      expect(screen).toHavePathname('/');
    });
    expect(screen.getByTestId('home-greeting')).toBeOnTheScreen();
  });
});

describe('erreurs de toute l’appli', () => {
  it('« unauthorized » à la lecture de la liste ouvre aussi les Réglages', async () => {
    startServer((request) =>
      request.path === '/conversations'
        ? envelope(401, 'unauthorized', "Code d'accès incorrect.")
        : undefined,
    );

    await openChat();

    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });
    expect(screen.getByTestId('connection-result')).toHaveTextContent("Code d'accès incorrect.");
  });

  it('plusieurs refus en même temps n’ouvrent les Réglages qu’une fois', async () => {
    startServer(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));

    await openChat();

    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });
    // La liste et les messages ont tous deux été refusés.
    await waitFor(() => {
      expect(useMessageStore.getState().error).toBe("Code d'accès incorrect.");
    });
    expect(settingsInHistory()).toBe(1);
  });

  it('un refus pendant que les Réglages sont ouverts ne les rouvre pas', async () => {
    let refused = false;
    startServer(() =>
      refused ? envelope(401, 'unauthorized', "Code d'accès incorrect.") : undefined,
    );
    await openChat();
    await waitForHistory();
    await openSettings();
    await fireEvent.changeText(screen.getByLabelText('Adresse du serveur'), 'http://10.0.0.2:3000');
    refused = true;

    await backToForeground();

    await waitFor(() => {
      expect(useConversationStore.getState().error).toBe("Code d'accès incorrect.");
    });
    expect(screen).toHavePathname('/settings');
    expect(settingsInHistory()).toBe(1);
    // Ce qui est en train d'être tapé reste, et l'écran ne change pas de paramètres.
    expect(screen.getByLabelText('Adresse du serveur')).toHaveDisplayValue('http://10.0.0.2:3000');
    expect(screen.queryByTestId('connection-result')).toBeNull();
  });

  it.each(['sync', 'microtask'] as const)(
    'deux refus coup sur coup (%s) ne laissent qu’un écran Réglages dans l’historique',
    async (mode) => {
      startServer();
      await openChat();
      await waitForHistory();
      const push = router.push.bind(router);
      let fired = false;
      // A second refusal arrives as the first one opens Réglages, before the path changes.
      jest.spyOn(router, 'push').mockImplementation((...args: Parameters<typeof router.push>) => {
        push(...args);
        if (fired) return;
        fired = true;
        const second = () => {
          useConversationStore.getState().reportFailure({ kind: 'unauthorized' }, null);
        };
        if (mode === 'sync') second();
        else queueMicrotask(second);
      });

      await act(async () => {
        useConversationStore.getState().reportFailure({ kind: 'unauthorized' }, null);
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen).toHavePathname('/settings');
      });
      expect(settingsInHistory()).toBe(1);
    },
  );

  it('« not_found » de la conversation ouverte sous les Réglages : Nouvelle discussion en les quittant', async () => {
    let deleted = false;
    startServer((request) => {
      if (!deleted) return undefined;
      if (request.path === MESSAGES_PATH)
        return envelope(404, 'not_found', 'Conversation introuvable.');
      if (request.path === '/conversations')
        return json({ conversations: [conversation(OTHER_CONVERSATION_ID, 'Autre')] });
      return undefined;
    });
    await openChat();
    await waitForHistory();
    await openSettings();
    deleted = true;

    // Au retour au premier plan, la conversation ouverte est relue : elle n'existe plus.
    await backToForeground();
    await waitFor(() => {
      expect(useMessageStore.getState().error).toBe('Conversation introuvable.');
    });
    expect(screen).toHavePathname('/settings');

    await act(() => {
      router.back();
    });

    await waitFor(() => {
      expect(screen).toHavePathname('/');
    });
    expect(screen.getByTestId('home-greeting')).toBeOnTheScreen();
  });

  it('au premier lancement, sans réglages, le retour au premier plan ne lit rien', async () => {
    resetSecureStore();
    startServer();
    await renderRouter('./src/app');
    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });

    await backToForeground();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(useConversationStore.getState().error).toBeNull();
    expect(useConversationStore.getState().connectivity).toBe('online');
  });

  it('« not_found » d’une autre conversation ne quitte pas la conversation ouverte', async () => {
    let deleted = false;
    startServer((request) => {
      if (request.method === 'PATCH')
        return envelope(404, 'not_found', 'Conversation introuvable.');
      // L'accueil ouvrirait cette conversation, plus récente, s'il était rouvert.
      if (deleted && request.path === '/conversations')
        return json({
          conversations: [conversation(NEWER_ID, 'Plus récente'), conversation(CONVERSATION_ID)],
        });
      return undefined;
    });
    await openChat();
    await waitForHistory();
    deleted = true;

    await act(async () => {
      await useConversationStore.getState().rename(OTHER_CONVERSATION_ID, 'Autre nom');
    });

    await waitFor(() => {
      expect(useConversationStore.getState().conversations[0]?.id).toBe(NEWER_ID);
    });
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(useConversationStore.getState().redirect).toBeNull();
  });
});

describe('retour au premier plan', () => {
  it('relit la liste et la conversation ouverte', async () => {
    let renamed = false;
    const server = startServer((request) =>
      renamed && request.path === '/conversations'
        ? json({ conversations: [conversation(CONVERSATION_ID, 'Crêpes et gaufres')] })
        : undefined,
    );
    await openChat();
    expect(await within(header()).findByText('Recettes')).toBeOnTheScreen();
    const lists = countRequests(server, 'GET', '/conversations');
    const reads = countRequests(server, 'GET', MESSAGES_PATH);
    renamed = true;

    await backToForeground();

    expect(await within(header()).findByText('Crêpes et gaufres')).toBeOnTheScreen();
    expect(countRequests(server, 'GET', '/conversations')).toBe(lists + 1);
    await waitFor(() => {
      expect(countRequests(server, 'GET', MESSAGES_PATH)).toBe(reads + 1);
    });
  });

  it('ne relit pas la conversation pendant une réponse : elle continue', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    const stream = await send(server);
    stream.push(start, delta('Il faut du lait'));
    expect(await screen.findByText('Il faut du lait')).toBeOnTheScreen();
    const lists = countRequests(server, 'GET', '/conversations');
    const reads = countRequests(server, 'GET', MESSAGES_PATH);

    await backToForeground();

    await waitFor(() => {
      expect(countRequests(server, 'GET', '/conversations')).toBe(lists + 1);
    });
    expect(countRequests(server, 'GET', MESSAGES_PATH)).toBe(reads);
    stream.push(delta(' et du sucre.'), done);
    expect(await screen.findByText('Il faut du lait et du sucre.')).toBeOnTheScreen();
  });

  it('n’écoute plus le premier plan une fois l’appli fermée', async () => {
    startServer();
    const { unmount } = await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
    await waitForHistory();
    // Le retour au premier plan de l'appli, et la reconnexion automatique du bandeau (#520).
    expect(appStateListeners.size).toBe(2);

    await unmount();

    expect(appStateListeners.size).toBe(0);
  });
});

describe('retour des Réglages', () => {
  it('Réglages puis Enregistrer pendant une réponse : la réponse continue', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    const stream = await send(server);
    stream.push(start, delta('Il faut du lait'));
    expect(await screen.findByText('Il faut du lait')).toBeOnTheScreen();

    await openSettings();
    await press('Enregistrer');
    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });

    expect(stream.aborted()).toBe(false);
    stream.push(delta(' et du sucre.'), done);
    expect(await screen.findByText('Il faut du lait et du sucre.')).toBeOnTheScreen();
    expect(await screen.findByRole('button', { name: 'Envoyer' })).toBeOnTheScreen();
  });

  it('après l’enregistrement, la liste des conversations est relue', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    const lists = countRequests(server, 'GET', '/conversations');
    await openSettings();

    await press('Enregistrer');

    await waitFor(() => {
      expect(countRequests(server, 'GET', '/conversations')).toBeGreaterThan(lists);
    });
  });

  it('après l’enregistrement, l’appli rouvre une conversation', async () => {
    startServer();
    await openChat();
    await waitForHistory();
    await openSettings();

    await press('Enregistrer');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(await screen.findByText('Une recette de crêpes ?')).toBeOnTheScreen();
  });
});

describe('humeurs et réponses interrompues', () => {
  const RETRY_PATH = `${MESSAGES_PATH}/retry`;

  function posts(server: Server): string[] {
    return server.requests.filter((r) => r.method === 'POST').map((r) => r.path);
  }

  function oups() {
    return screen.queryByTestId('murphy-oups', { includeHiddenElements: true });
  }

  /** Presses « Réessayer » under the reply, then waits for the retry stream. */
  async function retryReply(server: Server): Promise<FakeStream> {
    const count = server.streams.length;
    await press('Réessayer la réponse');
    await waitFor(() => {
      expect(server.streams).toHaveLength(count + 1);
    });
    const stream = server.streams[count];
    if (stream === undefined) throw new Error('Flux absent');
    return stream;
  }

  it.each([
    ['llm_error', 'Murphy a rencontré un problème. Réessaie.'],
    ['llm_timeout', 'Murphy ne répond pas. Réessaie.'],
  ] as const)(
    '« %s » : Murphy « oups », le message reçu, et « Réessayer » passe par la reprise',
    async (code, text) => {
      const server = startServer();
      await openChat();
      await waitForHistory();
      const stream = await send(server);

      stream.push(start, { type: 'error', code, message: text });
      stream.close();

      expect(await screen.findByTestId('chat-error')).toHaveTextContent(text);
      await waitFor(() => {
        expect(oups()).toBeOnTheScreen();
      });
      expect(screen.getByText("Murphy n'a pas pu répondre.")).toBeOnTheScreen();
      // Le message envoyé reste affiché, une seule fois.
      expect(screen.getAllByText('Et des gaufres ?')).toHaveLength(1);

      const retried = await retryReply(server);

      expect(posts(server)).toEqual([MESSAGES_PATH, RETRY_PATH]);
      expect(server.requests.at(-1)?.body).toBeUndefined();
      // En attendant le premier mot, Murphy réfléchit ; le bouton s'efface pendant la reprise.
      expect(await screen.findByLabelText('Murphy réfléchit')).toBeOnTheScreen();
      expect(oups()).toBeNull();
      expect(screen.queryByRole('button', { name: 'Réessayer la réponse' })).toBeNull();
      expect(screen.queryByTestId('chat-error')).toBeNull();
      retried.push(start, delta('Des gaufres, oui.'), done);
      expect(await screen.findByText('Des gaufres, oui.')).toBeOnTheScreen();
      expect(screen.getAllByText('Et des gaufres ?')).toHaveLength(1);
      expect(screen.queryByText("Murphy n'a pas pu répondre.")).toBeNull();
    },
  );

  it('« interrupted » après du texte : le texte reste, « Réponse interrompue » et « Réessayer »', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();
    const stream = await send(server);

    stream.push(start, delta('Il faut du lait'), {
      type: 'error',
      code: 'interrupted',
      message: 'La réponse a été interrompue.',
    });
    stream.close();

    expect(await screen.findByText('Réponse interrompue.')).toBeOnTheScreen();
    expect(screen.getByText('Il faut du lait')).toBeOnTheScreen();
    expect(oups()).toBeNull();
    const retried = await retryReply(server);
    expect(posts(server)).toEqual([MESSAGES_PATH, RETRY_PATH]);
    // Le texte partiel reste jusqu'au premier mot de la nouvelle réponse, et Murphy réfléchit.
    expect(screen.getByText('Il faut du lait')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy réfléchit')).toBeOnTheScreen();
    expect(screen.queryByText('Réponse interrompue.')).toBeNull();
    retried.push(start, delta('Il faut du beurre.'), done);
    expect(await screen.findByText('Il faut du beurre.')).toBeOnTheScreen();
    expect(screen.queryByText('Il faut du lait')).toBeNull();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
  });

  it('coupure du flux après du texte : le texte reste, « Réponse interrompue » et « Réessayer »', async () => {
    let saved = history;
    const server = startServer((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: saved })
        : undefined,
    );
    await openChat();
    await waitForHistory();
    const stream = await send(server);
    stream.push(start, delta('Il faut du lait'));
    expect(await screen.findByText('Il faut du lait')).toBeOnTheScreen();
    saved = [
      ...history,
      message('user', 'Et des gaufres ?'),
      message('assistant', 'Il faut du lait', 'interrupted'),
    ];

    // Le serveur s'arrête : le flux se ferme sans « done » ni « error ».
    stream.close();

    expect(await screen.findByText('Réponse interrompue.')).toBeOnTheScreen();
    expect(screen.getByText('Il faut du lait')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Réessayer la réponse' })).toBeEnabled();
  });

  it('une réponse en erreur relue depuis le serveur : Murphy « oups » et « Réessayer »', async () => {
    const failed = [...history, message('user', 'Et après ?'), message('assistant', '', 'error')];
    const server = startServer((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: failed })
        : undefined,
    );

    await openChat();

    expect(await screen.findByText("Murphy n'a pas pu répondre.")).toBeOnTheScreen();
    expect(oups()).toBeOnTheScreen();
    // Une seule reprise possible : celle de la dernière réponse.
    expect(screen.getAllByRole('button', { name: 'Réessayer la réponse' })).toHaveLength(1);
    await retryReply(server);
    expect(posts(server)).toEqual([RETRY_PATH]);
  });

  it('une réponse complète ne propose pas de reprise', async () => {
    startServer();

    await openChat();
    await waitForHistory();

    expect(screen.queryByRole('button', { name: 'Réessayer la réponse' })).toBeNull();
    expect(oups()).toBeNull();
  });
});

describe('bouton « tout en bas »', () => {
  it('ne passe pas d’une conversation à l’autre sur le même écran', async () => {
    startServer();
    await openChat();
    await waitForHistory();
    await fireEvent.scroll(screen.getByTestId('message-list'), {
      nativeEvent: {
        contentOffset: { x: 0, y: 0 },
        contentSize: { width: 400, height: 3_000 },
        layoutMeasurement: { width: 400, height: 800 },
      },
    });
    expect(screen.getByRole('button', { name: 'Défiler tout en bas' })).toBeOnTheScreen();

    // Le menu (tâche 9) changera de conversation sans quitter l'écran.
    await act(() => {
      router.setParams({ id: OTHER_CONVERSATION_ID });
    });

    await waitFor(() => {
      expect(useMessageStore.getState().conversationId).toBe(OTHER_CONVERSATION_ID);
    });
    expect(screen.getByTestId('chat-screen')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Défiler tout en bas' })).toBeNull();
  });
});

describe('ligne « Murphy a retenu »', () => {
  const FACT_ID = '3f1c2b4a-5d6e-4f70-8a9b-000000000001';
  const EVENT_ID = '6a7b8c9d-0e1f-4a2b-8c3d-000000000001';
  const updated = {
    id: EVENT_ID,
    kind: 'updated' as const,
    factId: FACT_ID,
    text: 'Habite à Grenoble',
    previous: 'Habite à Annecy',
    undone: false,
  };
  const fact = {
    id: FACT_ID,
    text: 'Habite à Grenoble',
    origin: 'said',
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
    conversationId: CONVERSATION_ID,
    conversationTitle: 'Recettes',
  };
  const UPDATED_LINE = 'Murphy a mis à jour : Habite à Grenoble, avant : Habite à Annecy';

  /** The conversation, its reply holding `memory`; the memory routes answer like the server. */
  function memoryServer(memory: object[], undo: () => Response) {
    return startServer((request) => {
      if (request.method === 'GET' && request.path === MESSAGES_PATH)
        return json({
          messages: [
            message('user', 'En fait j’habite à Grenoble.'),
            { ...message('assistant', 'Je corrige.'), memory },
          ],
        });
      if (request.method === 'GET' && request.path === '/memory') return json({ facts: [fact] });
      if (request.method === 'POST' && request.path === `/memory/events/${EVENT_ID}/undo`)
        return undo();
      return undefined;
    });
  }

  it('relue au chargement, elle s’annule depuis son panneau et en garde la trace', async () => {
    const server = memoryServer([updated], () => json({ events: [{ ...updated, undone: true }] }));
    await openChat();

    await fireEvent.press(await screen.findByRole('button', { name: UPDATED_LINE }));
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Annuler : revenir à « Habite à Annecy »' }),
    );

    expect(
      await screen.findByRole('button', { name: 'Mise à jour annulée : Habite à Annecy' }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('memory-line-panel')).toBeNull();
    expect(countRequests(server, 'POST', `/memory/events/${EVENT_ID}/undo`)).toBe(1);
  });

  it('une annulation refusée (409) : le message du serveur, la ligne ne change pas', async () => {
    memoryServer([updated], () =>
      envelope(409, 'conflict', 'Ce fait a changé depuis : l’annulation n’est plus possible.'),
    );
    await openChat();

    await fireEvent.press(await screen.findByRole('button', { name: UPDATED_LINE }));
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Annuler : revenir à « Habite à Annecy »' }),
    );

    expect(
      await screen.findByText('Ce fait a changé depuis : l’annulation n’est plus possible.'),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: UPDATED_LINE })).toBeOnTheScreen();
  });

  it('« Voir toute la mémoire » ouvre l’écran Mémoire', async () => {
    memoryServer([updated], () => json({ events: [] }));
    await openChat();

    await fireEvent.press(await screen.findByRole('button', { name: UPDATED_LINE }));
    await fireEvent.press(screen.getByRole('link', { name: 'Voir toute la mémoire' }));

    await waitFor(() => {
      expect(screen).toHavePathname('/memory');
    });
  });

  it('arrive en direct pendant la réponse', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();

    const stream = await send(server, 'Retiens que j’aime le thé.');
    stream.push(start, {
      type: 'memory',
      event: { id: EVENT_ID, kind: 'saved', factId: FACT_ID, text: 'Aime le thé', undone: false },
    });

    expect(
      await screen.findByRole('button', { name: 'Murphy a retenu : Aime le thé' }),
    ).toBeOnTheScreen();
    stream.push(delta('C’est noté.'), done);
    stream.close();
    expect(await screen.findByText('C’est noté.')).toBeOnTheScreen();
  });
});

describe('carte de proposition d’issue', () => {
  const DECISION_PATH = `/actions/${ACTION_ID}/decision`;
  const CREATED_LINE =
    'Issue 182 créée : fix(mobile): la liste des sources ne défile pas. Ouvrir le détail';
  const asked = message('user', 'Il y a un bug avec les sources.');
  const proposed = message('assistant', 'Je te propose cette issue.');

  /** The conversation, its reply holding `action()`; the decision route answers `decide()`. */
  function actionServer(action: () => object, decide: () => Response | Promise<Response>) {
    return startServer((request) => {
      if (request.method === 'GET' && request.path === MESSAGES_PATH)
        return json({ messages: [asked, { ...proposed, actions: [action()] }] });
      if (request.method === 'POST' && request.path === DECISION_PATH) return decide();
      return undefined;
    });
  }

  it('relue au chargement, « Créer l’issue » la crée, et la carte devient une ligne', async () => {
    const server = actionServer(issueAction, () => json(createdIssue()));
    await openChat();

    await fireEvent.press(await screen.findByRole('button', { name: 'Créer l’issue' }));

    expect(await screen.findByRole('button', { name: CREATED_LINE })).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card')).toBeNull();
    const decisions = server.requests.filter(
      (r) => r.method === 'POST' && r.path === DECISION_PATH,
    );
    expect(decisions.map((r) => r.body)).toEqual([{ decision: 'confirm' }]);
  });

  it('pendant l’envoi, la carte montre la création et ne renvoie rien', async () => {
    let answer!: (response: Response) => void;
    const server = actionServer(
      issueAction,
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    await openChat();

    await fireEvent.press(await screen.findByRole('button', { name: 'Créer l’issue' }));

    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Création sur GitHub…');
    expect(screen.getByRole('button', { name: 'Créer l’issue' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Créer l’issue' }));
    expect(countRequests(server, 'POST', DECISION_PATH)).toBe(1);
    await act(async () => {
      answer(json(createdIssue()));
      await Promise.resolve();
    });
    expect(await screen.findByRole('button', { name: CREATED_LINE })).toBeOnTheScreen();
  });

  it('un refus 409 : le message du serveur, puis l’état de l’action relu', async () => {
    let saved = issueAction();
    const server = actionServer(
      () => saved,
      () => {
        // Created meanwhile from another screen: the server says so, and keeps it done.
        saved = createdIssue();
        return envelope(409, 'conflict', 'Cette action est déjà faite.');
      },
    );
    await openChat();

    await fireEvent.press(await screen.findByRole('button', { name: 'Créer l’issue' }));

    expect(await screen.findByRole('button', { name: CREATED_LINE })).toBeOnTheScreen();
    expect(countRequests(server, 'GET', MESSAGES_PATH)).toBe(2);
  });

  it('une panne pendant la création, puis la relecture la montre créée : ligne sans message', async () => {
    let saved = issueAction();
    actionServer(
      () => saved,
      () => {
        // Created, but the answer is lost on the way.
        saved = createdIssue();
        return Promise.reject(new TypeError('Network request failed'));
      },
    );
    await openChat();

    await fireEvent.press(await screen.findByRole('button', { name: 'Créer l’issue' }));

    expect(await screen.findByRole('button', { name: CREATED_LINE })).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-error')).toBeNull();
  });

  it('en cours : plus relue hors de l’écran (Réglages, Nouvelle discussion), relue au retour', async () => {
    const server = actionServer(
      () => issueAction({ state: 'running' }),
      () => json(issueAction({ state: 'running' })),
    );
    await openChat();
    expect(await screen.findByText('Création sur GitHub…')).toBeOnTheScreen();
    const reads = () => countRequests(server, 'GET', MESSAGES_PATH);
    const wait = async (ms: number) => {
      await act(async () => {
        jest.advanceTimersByTime(ms);
        await Promise.resolve();
      });
    };

    await openSettings();
    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });
    const left = reads();
    await wait(ACTION_POLL_MS * 3);
    expect(reads()).toBe(left);

    await act(() => {
      router.back();
    });
    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    await wait(ACTION_POLL_MS);
    await waitFor(() => {
      expect(reads()).toBeGreaterThan(left);
    });

    // Nouvelle discussion : l’écran de la discussion reste monté sous le menu, hors de vue.
    await act(() => {
      router.navigate('/');
    });
    await waitFor(() => {
      expect(screen).toHavePathname('/');
    });
    const away = reads();
    await wait(ACTION_POLL_MS * 3);
    expect(reads()).toBe(away);
  });

  it('en cours : relue jusqu’à sa fin, sauf en arrière-plan, et relue au retour', async () => {
    let saved = issueAction({ state: 'running' });
    const server = actionServer(
      () => saved,
      () => json(saved),
    );
    await openChat();
    expect(await screen.findByText('Création sur GitHub…')).toBeOnTheScreen();
    const reads = () => countRequests(server, 'GET', MESSAGES_PATH);
    const wait = async (ms: number) => {
      await act(async () => {
        jest.advanceTimersByTime(ms);
        await Promise.resolve();
      });
    };

    await wait(ACTION_POLL_MS);
    await waitFor(() => {
      expect(reads()).toBe(2);
    });

    await act(async () => {
      for (const listener of appStateListeners) listener('background');
      await Promise.resolve();
    });
    await wait(ACTION_POLL_MS * 3);
    expect(reads()).toBe(2);

    saved = createdIssue();
    await act(async () => {
      for (const listener of appStateListeners) listener('active');
      await Promise.resolve();
    });

    expect(await screen.findByRole('button', { name: CREATED_LINE })).toBeOnTheScreen();
    expect(reads()).toBe(3);
  });

  it('arrive en direct pendant la réponse', async () => {
    const server = startServer();
    await openChat();
    await waitForHistory();

    const stream = await send(server, 'Il y a un bug avec les sources.');
    stream.push(start, { type: 'action-proposed', action: issueAction() });

    expect(await screen.findByTestId('action-card')).toBeOnTheScreen();
    stream.push(delta('Je te propose cette issue.'), done);
    stream.close();
    expect(await screen.findByText('Je te propose cette issue.')).toBeOnTheScreen();
  });
});

describe('les cartes des listes (#277)', () => {
  it('une action de Murphy sur une liste montre sa carte, et « Voir la liste » ouvre la liste', async () => {
    const COURSES_ID = listId(1);
    const server = startServer((request) => {
      if (request.method === 'GET' && request.path === `/lists/${COURSES_ID}`)
        return json({
          list: {
            id: COURSES_ID,
            name: 'Courses',
            fixed: false,
            createdAt: '2026-12-08T10:00:00.000Z',
            updatedAt: '2026-12-08T10:00:00.000Z',
          },
          items: [
            {
              id: 'aaaaaaaa-1111-4111-8111-111111111111',
              listId: COURSES_ID,
              text: 'Lait',
              checked: false,
              checkedAt: null,
              aisle: null,
            },
          ],
        });
      if (request.method === 'GET' && request.path === '/lists')
        return json({
          lists: [
            {
              id: COURSES_ID,
              name: 'Courses',
              fixed: false,
              createdAt: '2026-12-08T10:00:00.000Z',
              updatedAt: '2026-12-08T10:00:00.000Z',
              todoCount: 1,
              itemCount: 1,
            },
          ],
        });
      return undefined;
    });
    await openChat(OTHER_CONVERSATION_ID);
    await waitFor(() => {
      expect(within(header()).getByText('Nouvelle discussion')).toBeOnTheScreen();
    });

    const stream = await send(server, 'Ajoute du lait aux courses');
    stream.push(
      start,
      toolStart(1, 'ajoute des éléments à « Courses »', 'lists'),
      toolResult(1, 'a ajouté des éléments à « Courses »', {
        tool: 'lists',
        state: 'done',
        list: listCard('added', 'Courses', [{ text: 'Lait' }]),
      }),
      delta('C’est noté, il y a maintenant 1 chose sur ta liste de courses.'),
      done,
    );
    stream.close();

    expect(await screen.findByText('Courses · ajouté')).toBeOnTheScreen();
    expect(screen.getByText('Lait')).toBeOnTheScreen();
    // La carte remplace la bulle de l'outil : rien à compter.
    expect(screen.queryByTestId('steps-button')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Voir la liste Courses' }));
    expect(await screen.findByTestId('list-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('list-title')).toHaveTextContent('Courses');
    expect(screen.getByRole('checkbox', { name: 'Lait' })).toBeOnTheScreen();
  });
});

describe('les cartes des listes relues avec la discussion (#277)', () => {
  it('une discussion rouverte montre la carte, sans bulle à compter', async () => {
    const reply = {
      ...message('assistant', 'C’est noté.'),
      activity: [
        {
          tool: 'lists',
          label: 'a ajouté des éléments à « Courses »',
          state: 'done',
          list: listCard('added', 'Courses', [{ text: 'Lait' }]),
        },
      ],
    };
    startServer((request) =>
      request.method === 'GET' && request.path === MESSAGES_PATH
        ? json({ messages: [message('user', 'Ajoute du lait aux courses'), reply] })
        : undefined,
    );

    await openChat();

    expect(await screen.findByText('Courses · ajouté')).toBeOnTheScreen();
    expect(screen.getByText('Lait')).toBeOnTheScreen();
    expect(screen.queryByTestId('steps-button')).toBeNull();
  });
});
