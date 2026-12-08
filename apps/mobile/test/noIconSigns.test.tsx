import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';

import { fetch as appFetch } from '../src/api/fetch';
import { useSettingsStore } from '../src/settings/store';
import { useConversationStore } from '../src/state/conversations';
import { useMessageStore } from '../src/state/messages';
import {
  CONVERSATION_ID,
  conversation,
  createdIssue,
  delta,
  done,
  fakeStream,
  json,
  message,
  serve,
  source,
  sourcesEvent,
  start,
  toolResult,
  toolStart,
  type FakeStream,
} from './fakeServer';
import { memoryCard } from './memoryFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from './preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from './secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('./secureStore')>('./secureStore').nativeSecureStoreMock,
);
jest.mock('../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));
// Un téléphone avec une barre d'état et une barre de gestes : les marges doivent être appliquées.
const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));
jest.mock('expo-keep-awake', () => ({ useKeepAwake: () => undefined }));

const fetchMock = jest.mocked(appFetch);
const MESSAGES_PATH = `/conversations/${CONVERSATION_ID}/messages`;

/**
 * Les signes qui servent d'icône (issue #273) : l'appli ne les rend plus jamais en texte. Ce sont
 * ceux qui étaient dessinés en texte avant Lucide : plein, menu, retour, envoi, arrêt, réglages,
 * croix, coche, interdit, chevrons, marque de fait déduit, lien externe. La puce seule est
 * interdite aussi ; une suite d'au moins trois puces est un masque (« •••• enregistré »), pas une
 * icône.
 */
const SIGNS = /[＋☰←→↑↓■⚙✕✓⊘›‹⌄✦↗•]/;
/** Les emoji : l'appli n'en met aucun, dans ses textes comme dans ses icônes. */
const EMOJI = /\p{Extended_Pictographic}/u;

/** The rendered strings of every text on the current screen, nested texts included. */
function renderedTexts(node: ReturnType<typeof screen.toJSON> | null): string[] {
  if (node === null) return [];
  const texts: string[] = [];
  if (node.type === 'Text') {
    for (const child of node.children) {
      if (typeof child === 'string') texts.push(child);
      else if (typeof child === 'object') texts.push(...renderedTexts(child));
    }
  } else {
    for (const child of node.children) {
      if (typeof child === 'object') texts.push(...renderedTexts(child));
    }
  }
  return texts;
}

/** Fails with the offending texts, empty when the screen shows no sign and no emoji. */
function expectNoIconSign(): void {
  const offenders = renderedTexts(screen.toJSON()).filter((text) => {
    const withoutMask = text.replace(/•{3,}/g, '');
    return SIGNS.test(withoutMask) || EMOJI.test(withoutMask);
  });
  expect(offenders).toEqual([]);
}

const history = [
  message('user', 'Une recette de crêpes ?'),
  message('assistant', 'Il faut de la farine et des œufs.'),
  {
    ...message('assistant', 'C’est fait : je t’ai signalé le bug.'),
    actions: [createdIssue()],
  },
  message('user', 'Montre-moi ce que tu sais faire.'),
];

/** The server: one conversation, `history` in it. Each send opens a stream fed by the test. */
function startServer(memory: object[] = []): Server {
  const streams: FakeStream[] = [];
  serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.method === 'GET' && request.path === '/conversations')
      return json({ conversations: [conversation(CONVERSATION_ID)] });
    if (request.method === 'GET' && request.path === MESSAGES_PATH)
      return json({ messages: history });
    if (request.method === 'GET' && request.path === '/memory') return json({ facts: memory });
    if (request.method === 'POST' && request.path.endsWith('/messages')) {
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    }
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
  return { streams };
}

interface Server {
  streams: FakeStream[];
}

async function open(route: string): Promise<void> {
  await renderRouter('./src/app', { initialUrl: route });
}

/** Sends `text`, then returns the server stream to feed. */
async function send(server: Server, text: string): Promise<FakeStream> {
  await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), text);
  await fireEvent.press(screen.getByRole('button', { name: 'Envoyer' }));
  await waitFor(() => {
    expect(server.streams).toHaveLength(1);
  });
  const stream = server.streams[0];
  if (stream === undefined) throw new Error('Flux absent');
  return stream;
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({ settings: undefined });
  fetchMock.mockReset();
  useMessageStore.setState({ conversationId: null, loaded: false });
  useConversationStore.setState({
    conversations: [],
    loaded: false,
    error: null,
    redirect: null,
    connectivity: 'online',
  });
});

describe('aucun signe ni emoji rendu comme icône (#273)', () => {
  it('accueil : la liste des conversations et les phrases de Murphy', async () => {
    startServer();
    await open('/');
    await waitFor(() => {
      expect(useConversationStore.getState().loaded).toBe(true);
    });
    expectNoIconSign();
  });

  it('menu de côté : le bouton du menu, les conversations, les Réglages', async () => {
    startServer();
    await open('/');
    await waitFor(() => {
      expect(useConversationStore.getState().loaded).toBe(true);
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Ouvrir le menu' }));
    within(screen.getByTestId('drawer-content')).getByLabelText('Réglages');
    expectNoIconSign();
    await fireEvent.press(screen.getByLabelText('Fermer le menu'));
  });

  it('discussion chargée : messages, ligne d’action décidée, saisie', async () => {
    startServer();
    await open(`/c/${CONVERSATION_ID}`);
    await screen.findByText('Une recette de crêpes ?');
    await screen.findByRole('button', {
      name: 'Issue 182 créée : fix(mobile): la liste des sources ne défile pas. Ouvrir le détail',
    });
    expectNoIconSign();
  });

  it('panneau de détail d’une action : la ligne, le lien vers GitHub', async () => {
    startServer();
    await open(`/c/${CONVERSATION_ID}`);
    await fireEvent.press(
      await screen.findByRole('button', {
        name: 'Issue 182 créée : fix(mobile): la liste des sources ne défile pas. Ouvrir le détail',
      }),
    );
    await within(screen.getByTestId('action-detail')).findByText(/Voir sur GitHub/);
    expectNoIconSign();
  });

  it('discussion pendant une réponse : étapes, sources, mémoire, saisie', async () => {
    const server = startServer();
    await open(`/c/${CONVERSATION_ID}`);
    await screen.findByText('Une recette de crêpes ?');

    const stream = await send(server, 'Montre-moi ce que tu sais faire.');
    stream.push(start);
    stream.push(toolStart(9, 'regarde la date et l’heure', 'datetime'));
    stream.push(toolResult(9, undefined, { tool: 'datetime', state: 'done' }));
    stream.push(toolStart(1, 'cherche « crêpes » sur internet', 'web_search'));
    stream.push(toolResult(1, undefined, { tool: 'web_search', state: 'failed' }));
    stream.push(sourcesEvent(source(1, 'exemple.test'), source(2, 'autre.exemple')));
    stream.push({
      type: 'memory',
      event: {
        id: '5a4b3c2d-1e0f-4a5b-8c9d-000000000001',
        kind: 'saved',
        factId: '3f1c2b4a-5d6e-4f70-8a9b-000000000001',
        text: 'Aime le thé',
        undone: false,
      },
    });
    stream.push(delta('Voilà ce que je sais faire.\n\n- Chercher sur le web\n- Lire une page'));
    stream.push(done);
    stream.close();

    // Pendant la réponse, le bouton d'envoi est devenu « Arrêter la réponse » (le carré).
    expectNoIconSign();
    await screen.findByText('Chercher sur le web');
    await screen.findByText('Lire une page');
    expectNoIconSign();
  });

  it('écran Mémoire : les faits, le bouton d’ajout', async () => {
    startServer(memoryCard(3));
    await open('/memory');
    await screen.findByText('Fait numéro 0');
    expectNoIconSign();
  });

  it('écran Réglages : connexion et personnalité', async () => {
    startServer();
    await open('/settings');
    await screen.findByLabelText('Adresse du serveur');
    expectNoIconSign();
  });

  it('feuille d’ajout de photo : appareil et galerie', async () => {
    startServer();
    await open(`/c/${CONVERSATION_ID}`);
    await screen.findByText('Une recette de crêpes ?');
    await fireEvent.press(screen.getByRole('button', { name: 'Ajouter une photo' }));
    await within(screen.getByTestId('add-photo-sheet')).findByText('Choisir dans la galerie');
    expectNoIconSign();
  });
});
