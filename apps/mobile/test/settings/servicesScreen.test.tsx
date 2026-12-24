import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import {
  AppState,
  StyleSheet,
  type AppStateStatus,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors, MIN_TOUCH, spacing } from '../../src/theme';
import { DICO, NOTES, TASKS, json, serveMcp, serversList } from '../mcpFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { scrollBottomPadding } from '../scrollContent';
import { resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Un téléphone en navigation par boutons, dessiné bord à bord : le bas du défilement en dépend.
const INSETS = { top: 24, bottom: 48, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

const fetchMock = jest.mocked(appFetch);
const EXPLANATION = 'Branche des serveurs MCP : leurs outils deviennent des outils de Murphy.';
const OAUTH_TITLE = 'Pas de connexion par compte (OAuth) pour l’instant.';
const OAUTH_TEXT =
  'Un serveur qui demande de « se connecter avec » un compte ne peut pas être ajouté ; une clé suffit pour les autres.';
const COUNT_NOTE =
  '« 2 outils sur 3 » : ceux que Murphy peut utiliser, sur ceux que le serveur propose.';

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

async function openScreen(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/services' });
  await screen.findByTestId('services-screen');
}

const changes: ((state: AppStateStatus) => void)[] = [];
const appStateEvents = jest.spyOn(AppState, 'addEventListener').mockImplementation((type, h) => {
  if (type === 'change') changes.push(h);
  return { remove: jest.fn() };
});

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

let listRead: jest.SpyInstance;

beforeEach(() => {
  changes.length = 0;
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  listRead = jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  listRead.mockRestore();
});

afterAll(() => {
  appStateEvents.mockRestore();
});

describe('écran Réglages › Services (#479)', () => {
  it('laisse la place à la barre de navigation sous le défilement (#500)', async () => {
    serveMcp(fetchMock, () => json(serversList([NOTES])));
    await openScreen();
    await screen.findByText(EXPLANATION);

    expect(scrollBottomPadding('services-screen')).toBe(INSETS.bottom + spacing[4]);
  });

  it('titre l’écran « Services »', async () => {
    serveMcp(fetchMock, () => json(serversList([NOTES])));
    await openScreen();

    expect(JSON.stringify(screen.toJSON())).toContain('"title":"Services"');
  });

  it('une ligne par serveur : nom, en ligne ou local, outils, état', async () => {
    serveMcp(fetchMock, () => json(serversList([NOTES, DICO, TASKS])));
    await openScreen();

    expect(await screen.findByText(EXPLANATION)).toBeOnTheScreen();
    const notes = screen.getByRole('button', {
      name: 'Notes de test, en ligne, 2 outils sur 3, connecté',
    });
    expect(within(notes).getByText('Notes de test')).toBeOnTheScreen();
    expect(within(notes).getByText('En ligne · 2 outils sur 3')).toBeOnTheScreen();
    expect(within(notes).getByText('Connecté')).toHaveStyle({ color: colors.success });
    expect(flatStyle(notes).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);

    const dico = screen.getByRole('button', {
      name: 'Dictionnaire de test, local, 1 outil sur 1, connecté',
    });
    expect(within(dico).getByText('Local · 1 outil sur 1')).toBeOnTheScreen();

    const tasks = screen.getByRole('button', {
      name: 'Tâches de test, en ligne, 4 outils, injoignable',
    });
    expect(within(tasks).getByText('En ligne · 4 outils')).toBeOnTheScreen();
    expect(within(tasks).getByText('Injoignable')).toHaveStyle({ color: colors.warning });

    expect(screen.getByText(COUNT_NOTE)).toBeOnTheScreen();
    const oauth = screen.getByTestId('services-oauth');
    expect(oauth).toHaveTextContent(`${OAUTH_TITLE} ${OAUTH_TEXT}`);
    expect(screen.getByRole('button', { name: 'Ajouter un serveur' })).toBeOnTheScreen();
  });

  it('un serveur en erreur : « Erreur » en rouge', async () => {
    serveMcp(fetchMock, () => json(serversList([{ ...DICO, state: 'error', error: 'crashed' }])));
    await openScreen();

    const dico = await screen.findByRole('button', {
      name: 'Dictionnaire de test, local, 1 outil, erreur',
    });
    expect(within(dico).getByText('Erreur')).toHaveStyle({ color: colors.danger });
  });

  it('sans serveur : l’état vide de la maquette', async () => {
    serveMcp(fetchMock, () => json(serversList([])));
    await openScreen();

    const empty = await screen.findByTestId('services-empty');
    expect(within(empty).getByText('Aucun serveur branché')).toBeOnTheScreen();
    expect(empty).toHaveTextContent(
      'Aucun serveur branchéUn serveur MCP en ligne (une adresse https://) ou local (une commande npx ou uvx).',
    );
    expect(screen.getByRole('button', { name: 'Ajouter un serveur' })).toBeOnTheScreen();
    expect(screen.queryByText(COUNT_NOTE)).toBeNull();
    expect(screen.queryByTestId('services-oauth')).toBeNull();
  });

  it('ouvre un serveur, et « Ajouter un serveur » ouvre le formulaire', async () => {
    serveMcp(fetchMock, (call) =>
      call.path === '/mcp/servers'
        ? json(serversList([NOTES]))
        : json({ server: NOTES, tools: [] }),
    );
    await openScreen();

    await fireEvent.press(
      await screen.findByRole('button', {
        name: 'Notes de test, en ligne, 2 outils sur 3, connecté',
      }),
    );
    expect(screen).toHavePathname(`/services/${NOTES.id}`);

    await renderRouter('./src/app', { initialUrl: '/services' });
    await fireEvent.press(await screen.findByRole('button', { name: 'Ajouter un serveur' }));
    expect(screen).toHavePathname('/services/add');
  });

  it('dit l’échec de la lecture, et « Réessayer » relit', async () => {
    let fail = true;
    serveMcp(fetchMock, () => (fail ? undefined : json(serversList([NOTES]))));
    await openScreen();

    expect(
      await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    fail = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText('Notes de test')).toBeOnTheScreen();
  });

  it('relit la liste au retour au premier plan', async () => {
    let list = serversList([NOTES]);
    serveMcp(fetchMock, () => json(list));
    await openScreen();
    await screen.findByText('Notes de test');

    list = serversList([NOTES, TASKS]);
    await act(async () => {
      for (const change of changes) change('background');
      for (const change of changes) change('active');
      await Promise.resolve();
    });
    expect(await screen.findByText('Tâches de test')).toBeOnTheScreen();
  });
});
