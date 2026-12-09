import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors, MIN_TOUCH } from '../../src/theme';
import { serve } from '../fakeServer';
import { item, list, listsServer, stateOf, type ListsState } from '../listsFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;

const COURSES = list(1, 'Courses');
const A_FAIRE = list(3, 'À faire', '2026-12-08T11:00:00.000Z');
const IDEA = list(2, 'Idées cadeaux', '2026-12-08T09:00:00.000Z');

/** Courses, four to do; À faire, one to do; Idées cadeaux, only checked items left. */
function initialState(): ListsState {
  return stateOf(
    [COURSES, IDEA, A_FAIRE],
    [
      item(10, COURSES.id, 'Lait'),
      item(11, COURSES.id, 'Pain'),
      item(12, COURSES.id, 'Tomates', true, '2026-12-08T11:00:00.000Z'),
      item(13, COURSES.id, 'Café', true, '2026-12-08T10:30:00.000Z'),
      item(16, COURSES.id, 'Sucre'),
      item(17, COURSES.id, 'Farine'),
      item(14, A_FAIRE.id, 'Réviser le vélo'),
      item(15, IDEA.id, 'Un livre', true, '2026-12-08T09:00:00.000Z'),
    ],
  );
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
}

/** Props of the first native element of this type in the rendered tree. */
function hostProps(type: string): Record<string, unknown> {
  const pending: unknown[] = [screen.toJSON()];
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
    } else if (node !== null && typeof node === 'object') {
      const host = node as HostNode;
      if (host.type === type) return host.props;
      pending.push(...(host.children ?? []));
    }
  }
  throw new Error(`Aucun élément ${type} dans l’arbre rendu`);
}

/** Opens the screen on this fake server's lists; the requests it received come back. */
async function openScreen(
  state: ListsState = initialState(),
  override?: Parameters<typeof listsServer>[2],
  awaitContent = 'lists-content',
): Promise<ReturnType<typeof serve>> {
  let requests!: ReturnType<typeof serve>;
  listsServer(
    (handler) => {
      requests = serve(fetchMock, BASE, handler);
    },
    state,
    override,
  );
  await renderRouter('./src/app', { initialUrl: '/lists' });
  await screen.findByTestId(awaitContent);
  return requests;
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  // L'écran Listes est au-dessus du menu : la liste des conversations n'y est pas relue.
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('écran Listes', () => {
  it('s’intitule « Listes »', async () => {
    await openScreen();

    // La pile native porte le titre dans la configuration de l'en-tête, pas dans un texte.
    expect(hostProps('RNSScreenStackHeaderConfig')).toMatchObject({ title: 'Listes' });
  });

  it('montre les listes dans l’ordre du serveur, avec leur compte', async () => {
    await openScreen();

    const rows = screen.getAllByTestId('lists-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.props['accessibilityLabel']).toBe('À faire, 1 à faire');
    expect(rows[1]?.props['accessibilityLabel']).toBe('Courses, 4 à faire');
    expect(rows[2]?.props['accessibilityLabel']).toBe('Idées cadeaux, tout est fait');
  });

  it('montre « Chargement… » pendant la lecture', async () => {
    // La lecture ne répond jamais dans ce test : le chargement reste affiché.
    fetchMock.mockImplementation(() => new Promise<Response>(() => null));
    await renderRouter('./src/app', { initialUrl: '/lists' });

    expect(screen.getByText('Chargement…')).toBeOnTheScreen();
  });

  it('sans aucune liste, montre l’état vide et garde « Nouvelle liste » ouvrable', async () => {
    await openScreen(stateOf([], []));

    expect(
      screen.getByText(
        'Pas encore de liste. Crée-en une ici, ou demande à Murphy : “Fais-moi une liste de courses”.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Nouvelle liste' })).toBeOnTheScreen();
  });

  it('dit l’échec de la lecture, sans garder une liste périmée', async () => {
    await openScreen(initialState(), () => new Response(null, { status: 500 }), 'lists-failed');

    expect(
      screen.getByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('lists-row')).toBeNull();
  });

  it('ouvre la liste pressée', async () => {
    await openScreen();

    await press(/^Courses,/);

    await screen.findByTestId('list-screen');
  });

  it('« Nouvelle liste » crée la liste et la montre', async () => {
    const requests = await openScreen();

    await press('Nouvelle liste');
    expect(screen.getByTestId('lists-new-panel')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('lists-new-name'), 'Épicerie');
    await fireEvent.press(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => {
      expect(screen.queryByTestId('lists-new-panel')).toBeNull();
    });
    await screen.findByText('Épicerie');
    expect(requests.filter((r) => r.method === 'POST' && r.path === '/lists')).toHaveLength(1);
  });

  it('un nom refusé par le serveur laisse le panneau ouvert, avec son message', async () => {
    await openScreen();

    await press('Nouvelle liste');
    await fireEvent.changeText(screen.getByTestId('lists-new-name'), 'Courses');
    await fireEvent.press(screen.getByRole('button', { name: 'Créer' }));

    expect(await screen.findByText('Une liste porte déjà ce nom.')).toBeOnTheScreen();
    expect(screen.getByTestId('lists-new-panel')).toBeOnTheScreen();
    expect(screen.getAllByTestId('lists-row')).toHaveLength(3);
  });

  it('relit les listes au retour sur l’écran', async () => {
    const requests = await openScreen();
    await press(/^Courses,/);
    await screen.findByTestId('list-screen');
    const readsOnOpen = requests.filter((r) => r.method === 'GET' && r.path === '/lists').length;

    await act(async () => {
      router.back();
      await Promise.resolve();
    });
    await screen.findByTestId('lists-content');

    expect(requests.filter((r) => r.method === 'GET' && r.path === '/lists').length).toBe(
      readsOnOpen + 1,
    );
  });

  it('donne à « Nouvelle liste » une zone tactile d’au moins 44 px', async () => {
    await openScreen();

    expect(flatStyle(screen.getByRole('button', { name: 'Nouvelle liste' }))).toMatchObject({
      minHeight: MIN_TOUCH,
    });
  });

  it('peint l’écran sur le fond du thème', async () => {
    await openScreen();

    expect(screen.getByTestId('lists-screen')).toHaveStyle({ backgroundColor: colors.background });
  });
});
