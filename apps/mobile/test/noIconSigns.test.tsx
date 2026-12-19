import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';

import { fetch as appFetch } from '../src/api/fetch';
import { pickFromGallery } from '../src/photos/picker';
import { useSettingsStore } from '../src/settings/store';
import { useConversationStore } from '../src/state/conversations';
import { useMessageStore } from '../src/state/messages';
import {
  CONVERSATION_ID,
  calendarAction,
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
import { CARD_SESSION, programCard, trainingAction, weekCard } from './trainingCardFixtures';
import { item, list, listsServer, stateOf, type ListsState } from './listsFixtures';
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
// Les photos viennent de la galerie simulée de test/screens/photos.test.tsx : les fichiers sont
// des octets inventés, préparés sans vraie image.
jest.mock('../src/photos/picker', () => ({ takePhoto: jest.fn(), pickFromGallery: jest.fn() }));
jest.mock('../src/photos/prepare', () => ({
  ...jest.requireActual<object>('../src/photos/prepare'),
  preparePhoto: (uri: string) =>
    Promise.resolve({ uri: uri.replace('origine', 'reduite'), width: 1600, height: 1200 }),
}));
jest.mock('../src/photos/files', () => ({
  readPhotoBytes: () => Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])),
  deletePhotoFile: jest.fn(),
  deletePickedCopy: jest.fn(),
}));

const fetchMock = jest.mocked(appFetch);
const MESSAGES_PATH = `/conversations/${CONVERSATION_ID}/messages`;

/**
 * Les signes qui servent d'icône (issue #273) : l'interface ne les rend plus jamais en texte. Ce
 * sont ceux qui étaient dessinés en texte avant Lucide : plein, menu, retour, envoi, arrêt,
 * réglages, croix (✕ et ×), coche, interdit, chevrons (‹ › ⌄), marque de fait déduit, lien
 * externe, flèche du défilement. La puce seule est interdite aussi ; une suite d'au moins trois
 * puces est un masque (« •••• enregistré »), pas une icône.
 */
const SIGNS = /[＋☰←→↑↓■⚙✕×✓⊘›‹⌄✦↗•]/;
/**
 * Les bulles de message : le texte que Murphy ou la personne a écrit, où les guillemets français
 * imbriqués (« … ‹ … › … ») sont de la typographie légitime, pas des icônes. Tout le reste de
 * l'interface reste soumis aux signes : les bulles ne portent que le contenu des messages et les
 * photos, jamais de bouton ni d'icône.
 */
const MESSAGE_BUBBLES = new Set(['user-message', 'assistant-message']);
/**
 * Les emoji : l'appli n'en met aucun, dans ses textes comme dans ses icônes. ©, ® et ™ ne comptent
 * pas : un texte cité du web peut les porter, ils ne sont jamais dessinés comme icônes.
 */
const EMOJI = /\p{Extended_Pictographic}/u;

/** Nested French quotes, allowed in the text of a message bubble only. */
const QUOTES = /[‹›]/g;

/**
 * Les textes des cartes de l'entraînement qui portent les mots du modèle ou du serveur, tels
 * qu'écrits : un titre « Remise en forme → trail 25 km », un changement « 3 × 10 → 4 × 10 ».
 * Ce sont des textes, jamais des icônes : leurs signes sont permis, leurs emoji non. Le reste de
 * la carte, et ses icônes, restent soumis aux signes.
 */
const SERVER_TEXTS =
  /^action-(?:card|detail)-(?:title|line-\d+-(?:text|old)|plan-text|warn-text)$|^action-line-title$/u;

/** The signs, all of them, dropped from a text of the server. */
const ALL_SIGNS = new RegExp(SIGNS.source, 'gu');

/**
 * The texts of the subtree of `node`, nested texts included; ‹ › dropped inside a bubble, the
 * signs inside a text of the server.
 */
function renderedTexts(node: ReturnType<typeof screen.toJSON> | null, inBubble = false): string[] {
  if (node === null) return [];
  const { testID: testId } = node.props as { testID?: string };
  const bubble = inBubble || (testId !== undefined && MESSAGE_BUBBLES.has(testId));
  const server = testId !== undefined && SERVER_TEXTS.test(testId);
  const texts: string[] = [];
  for (const child of node.children) {
    if (typeof child === 'string') {
      if (node.type !== 'Text') continue;
      if (server) texts.push(child.replace(ALL_SIGNS, ''));
      else texts.push(bubble ? child.replace(QUOTES, '') : child);
    } else if (typeof child === 'object') texts.push(...renderedTexts(child, bubble));
  }
  return texts;
}

/** Fails with the offending texts, empty when the interface shows no sign and no emoji. */
function expectNoIconSign(): void {
  const offenders = renderedTexts(screen.toJSON()).filter((text) => {
    const withoutMask = text.replace(/•{3,}/g, '').replace(/[©®™]/g, '');
    return SIGNS.test(withoutMask) || EMOJI.test(withoutMask);
  });
  expect(offenders).toEqual([]);
}

const photo = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000000c${String(n)}`,
  width: 1600,
  height: 1200,
});

const history = [
  message('user', 'Une recette de crêpes ?'),
  {
    ...message('assistant', 'Il a dit « je cite ‹ oui › ».'),
    actions: [calendarAction()],
  },
  {
    ...message('assistant', 'C’est fait : je t’ai signalé le bug.'),
    actions: [createdIssue()],
  },
  { ...message('user', 'Et voilà les photos.'), photos: [photo(1), photo(2)] },
  message('user', 'Montre-moi ce que tu sais faire.'),
];

/** The server: one conversation, `history` in it. Each send opens a stream fed by the test. */
function startServer(memory: object[] = [], messages: object[] = history): Server {
  const streams: FakeStream[] = [];
  serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.method === 'GET' && request.path === '/conversations')
      return json({ conversations: [conversation(CONVERSATION_ID)] });
    if (request.method === 'GET' && request.path === MESSAGES_PATH) return json({ messages });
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

const COURSES = list(1, 'Courses');

/** Courses : Lait à faire, Tomates cochée ; la lecture des conversations reste servie. */
function listsState(): ListsState {
  return stateOf(
    [COURSES],
    [
      item(10, COURSES.id, 'Lait'),
      item(14, COURSES.id, 'Tomates', true, '2026-12-08T11:00:00.000Z'),
    ],
  );
}

/** Serves the conversations' reads, then hands the rest to the lists' fake server. */
function startListServer(): void {
  listsServer((handler) => {
    serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
      if (request.method === 'GET' && request.path === '/conversations')
        return json({ conversations: [conversation(CONVERSATION_ID)] });
      if (request.method === 'GET' && request.path.endsWith('/messages'))
        return json({ messages: [] });
      return handler(request);
    });
  }, listsState());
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
    // Le bouton d'envoi est devenu « Arrêter la réponse » : le carré est une icône, vérifié ici.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Arrêter la réponse' })).toBeOnTheScreen();
    });
    expectNoIconSign();
    stream.push(start);
    stream.push(toolStart(9, 'regarde la date et l’heure', 'datetime'));
    stream.push(toolResult(9, undefined, { tool: 'datetime', state: 'done' }));
    stream.push(toolStart(1, 'cherche « crêpes » sur internet', 'web_search'));
    stream.push(toolResult(1, undefined, { tool: 'web_search', state: 'failed' }));
    // Sans résultat avant la fin du flux : l'étape est marquée « (interrompu) », le ⊘ dessiné.
    stream.push(toolStart(2, 'lit la page recettes.exemple.test', 'read_page'));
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

    // La réponse est traitée : les étapes (coche, croix, interdit), les sources, la mémoire.
    await screen.findByText('Chercher sur le web');
    await screen.findByText('Lire une page');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Envoyer' })).toBeOnTheScreen();
    });
    expectNoIconSign();
  });

  it('étapes dépliées et panneau de la mémoire : leurs icônes', async () => {
    const server = startServer();
    await open(`/c/${CONVERSATION_ID}`);
    await screen.findByText('Une recette de crêpes ?');
    const stream = await send(server, 'Montre-moi ce que tu sais faire.');
    stream.push(start);
    stream.push(toolStart(9, 'regarde la date et l’heure', 'datetime'));
    stream.push(toolResult(9, undefined, { tool: 'datetime', state: 'done' }));
    stream.push(toolStart(1, 'cherche « crêpes » sur internet', 'web_search'));
    stream.push(toolResult(1, undefined, { tool: 'web_search', state: 'failed' }));
    // Sans résultat avant la fin du flux : l'étape est marquée « (interrompu) », le ⊘ dessiné.
    stream.push(toolStart(2, 'lit la page recettes.exemple.test', 'read_page'));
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
    stream.push(delta('Voilà.'));
    stream.push(done);
    stream.close();

    await screen.findByText('Voilà.');
    // Les étapes dépliées : coche, croix, interdit dessinés, jamais « ✓ », « ✗ » ni « ⊘ ».
    await fireEvent.press(screen.getByTestId('steps-button'));
    await waitFor(() => {
      expect(screen.getByTestId('steps-list')).toBeOnTheScreen();
    });
    expectNoIconSign();

    // Le panneau de la ligne de mémoire : « Voir toute la mémoire », avec son chevron d'icône.
    await fireEvent.press(screen.getByRole('button', { name: 'Murphy a retenu : Aime le thé' }));
    await within(screen.getByTestId('memory-line-panel')).findByRole('link', {
      name: 'Voir toute la mémoire',
    });
    expectNoIconSign();
  });

  it('carte d’agenda en attente : le corps de la carte', async () => {
    startServer();
    await open(`/c/${CONVERSATION_ID}`);
    await screen.findByText('Une recette de crêpes ?');
    await screen.findByRole('header', {
      name: 'Nouvel événement : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30',
    });
    expectNoIconSign();
  });

  it('cartes de l’entraînement : les textes du serveur gardent leurs signes, l’appli n’en dessine aucun', async () => {
    const id = (n: number) => `00000000-0000-4000-8000-0000000000e${String(n)}`;
    startServer(
      [],
      [
        {
          ...message('assistant', 'Voici ce que je te propose.'),
          actions: [
            trainingAction(programCard(), { id: id(1) }),
            trainingAction(weekCard(), { id: id(2) }),
            trainingAction(
              {
                kind: 'session_adjust',
                session: CARD_SESSION,
                changes: [{ tone: 'up', text: 'Fente avant : 3 × 10 → 4 × 10' }],
              },
              { id: id(3) },
            ),
            trainingAction(programCard(), {
              id: id(4),
              state: 'done',
              result: { label: 'Programme créé' },
            }),
          ],
        },
      ],
    );
    await open(`/c/${CONVERSATION_ID}`);
    // Plusieurs cartes dans la réponse : un carrousel, chacune « Proposition N sur M » (#314).
    await screen.findByRole('header', {
      name: 'Proposition 1 sur 4, Créer le programme : Remise en forme → trail 25 km',
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Voir la semaine type' }));
    // Les signes sont là, écrits par le modèle ou le serveur : la carte les montre tels quels.
    expect(screen.getByText('Fente avant : 3 × 10 → 4 × 10')).toBeOnTheScreen();
    expect(
      screen.getByText('Squat avec haltères : 3 × 10 à 16 kg → 4 × 8 à 18 kg'),
    ).toBeOnTheScreen();
    expect(screen.getByText('· Remise en forme → trail 25 km')).toBeOnTheScreen();
    expectNoIconSign();
  });

  it('photos en attente puis plein écran : les croix et les flèches', async () => {
    startServer();
    await open(`/c/${CONVERSATION_ID}`);
    await screen.findByText('Une recette de crêpes ?');

    // Deux photos en attente : la croix de retrait est une icône, jamais « × ».
    jest.mocked(pickFromGallery).mockResolvedValue({
      kind: 'picked',
      uris: ['file:///cache/origine-a.jpg', 'file:///cache/origine-b.jpg'],
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Ajouter une pièce jointe' }));
    await fireEvent.press(
      within(screen.getByTestId('add-photo-sheet')).getByText('Choisir dans la galerie'),
    );
    const thumbs = await screen.findAllByRole('button', {
      name: 'Photo 1 sur 2, la voir en grand',
    });
    expect(thumbs).toHaveLength(2);
    expectNoIconSign();

    // Le plein écran des photos en attente : flèches en icônes, jamais « ‹ » ni « › ».
    const [thumb] = thumbs;
    if (thumb === undefined) throw new Error('Vignette absente');
    await fireEvent.press(thumb);
    expect(screen.getByTestId('photo-viewer')).toBeOnTheScreen();
    expectNoIconSign();
    // Les flèches sont bien des boutons : de la première à la deuxième photo, les deux sens.
    await fireEvent.press(screen.getByRole('button', { name: 'Photo suivante' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Photo précédente' })).toBeOnTheScreen();
    });
    expectNoIconSign();
    await fireEvent.press(screen.getByLabelText('Fermer la photo'));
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
    await fireEvent.press(screen.getByRole('button', { name: 'Ajouter une pièce jointe' }));
    await within(screen.getByTestId('add-photo-sheet')).findByText('Choisir dans la galerie');
    expectNoIconSign();
  });

  it('tiroir des outils : le panneau et son entrée Listes', async () => {
    startListServer();
    await open('/');
    await waitFor(() => {
      expect(useConversationStore.getState().loaded).toBe(true);
    });

    await fireEvent.press(screen.getByRole('button', { name: 'Ouvrir les outils' }));
    await within(screen.getByTestId('tools-drawer-panel')).findByText('Listes');

    expectNoIconSign();
    await fireEvent.press(screen.getByLabelText('Fermer les outils'));
    await waitFor(() => {
      expect(screen.queryByTestId('tools-drawer')).toBeNull();
    });
  });

  it('page Listes : les lignes, le « + » et le panneau de création', async () => {
    startListServer();
    await open('/lists');
    await screen.findByText('Courses');
    expectNoIconSign();

    await fireEvent.press(screen.getByRole('button', { name: 'Nouvelle liste' }));
    await screen.findByTestId('lists-new-panel');
    expectNoIconSign();
  });

  it('page d’une liste : le champ d’ajout, les cases et les cochés', async () => {
    startListServer();
    await open(`/lists/${COURSES.id}`);
    await screen.findByTestId('list-content');
    expectNoIconSign();

    // Le panneau d'un élément : « Modifier » et « Supprimer ».
    await fireEvent(screen.getByRole('checkbox', { name: 'Lait' }), 'longPress');
    await screen.findByTestId('list-item-panel');
    expectNoIconSign();
    await fireEvent.press(
      screen.getByRole('button', { name: 'Fermer le panneau', includeHiddenElements: true }),
    );

    // Le menu de la liste : « Renommer » et « Supprimer ».
    await fireEvent.press(screen.getByRole('button', { name: 'Menu de la liste' }));
    await screen.findByTestId('list-menu-panel');
    expectNoIconSign();
  });
});
