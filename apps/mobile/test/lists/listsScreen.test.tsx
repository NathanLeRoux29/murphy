import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { notifyListsChanged } from '../../src/state/listsRefresh';
import { colors, fontFamily, MIN_TOUCH, spacing } from '../../src/theme';
import { serve } from '../fakeServer';
import { item, list, listsServer, stateOf, type ListsState } from '../listsFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Un téléphone avec une barre d'état et une barre de gestes : les marges doivent être appliquées.
const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;

const COURSES = list(1, 'Courses');
// La liste fixe du serveur (#457) : toujours en tête, même touchée moins récemment.
const A_FAIRE = list(3, 'À faire', '2026-12-08T08:00:00.000Z', true);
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
  it('s’intitule « Listes » dans son en-tête dessiné', async () => {
    await openScreen();

    // L'en-tête est dessiné par l'écran : le ☰ ouvre le menu de côté, comme dans la maquette.
    expect(screen.getByTestId('lists-title')).toHaveTextContent('Listes');
  });

  it('n’a pas d’en-tête natif', async () => {
    await openScreen();

    // Le titre porte par l'écran : la pile native ne dessine rien au-dessus.
    const pending: unknown[] = [screen.toJSON()];
    const titles: string[] = [];
    while (pending.length > 0) {
      const node = pending.shift();
      if (Array.isArray(node)) {
        pending.push(...(node as unknown[]));
        continue;
      }
      if (node === null || typeof node !== 'object') continue;
      const host = node as { type: string; props: Record<string, unknown>; children?: unknown[] };
      if (host.type === 'RNSScreenStackHeaderConfig' && typeof host.props['title'] === 'string') {
        titles.push(host.props['title']);
      }
      pending.push(...(host.children ?? []));
    }
    // Le groupe du menu porte une configuration morte (« (drawer) ») : jamais « Listes ».
    expect(titles).toEqual(expect.not.arrayContaining(['Listes']));
  });

  it('laisse la place à la barre d’état sur l’en-tête', async () => {
    await openScreen();

    // L'en-tête descend sous la barre d'état, comme celui de la page d'une liste.
    expect(screen.getByTestId('lists-header')).toHaveStyle({
      paddingTop: INSETS.top + spacing[2],
    });
  });

  it('montre le titre en 20 gras, comme dans la maquette', async () => {
    await openScreen();

    expect(flatStyle(screen.getByTestId('lists-title'))).toMatchObject({
      fontSize: 20,
      fontFamily: fontFamily.bold,
    });
  });

  it('ouvre le menu de côté depuis son ☰', async () => {
    await openScreen();

    await press('Ouvrir le menu');

    expect(screen.getByTestId('drawer-content')).toBeOnTheScreen();
  });

  it('montre les listes dans l’ordre du serveur, avec leur compte', async () => {
    await openScreen();

    const rows = screen.getAllByTestId('lists-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.props['accessibilityLabel']).toBe('À faire, 1 à faire');
    expect(rows[1]?.props['accessibilityLabel']).toBe('Courses, 4 à faire');
    expect(rows[2]?.props['accessibilityLabel']).toBe('Idées cadeaux, tout est fait');
  });

  it('propose des exemples de noms sans « À faire », qui existe déjà', async () => {
    await openScreen();
    await press('Nouvelle liste');

    expect(
      screen.getByText('Une liste de choses à cocher : « Courses », « Films »…'),
    ).toBeOnTheScreen();
  });

  it('pousse le compte et le chevron à droite du nom, comme dans la maquette', async () => {
    await openScreen();

    expect(flatStyle(screen.getByText('Courses'))).toMatchObject({ flex: 1 });
  });

  it('peint le « + » de « Nouvelle liste » à la couleur d’accent', async () => {
    await openScreen();

    expect(screen.getByTestId('lists-new-icon', { includeHiddenElements: true })).toHaveProp(
      'stroke',
      colors.accent,
    );
  });

  it('montre « Chargement… » pendant la lecture', async () => {
    // La lecture ne répond jamais dans ce test : le chargement reste affiché.
    fetchMock.mockImplementation(() => new Promise<Response>(() => null));
    await renderRouter('./src/app', { initialUrl: '/lists' });

    expect(screen.getByText('Chargement…')).toBeOnTheScreen();
  });

  it('sans aucune liste, montre l’état vide et garde « Nouvelle liste » ouvrable', async () => {
    // Le serveur a toujours « À faire » depuis #457 : cet état ne reste qu'un filet de sécurité.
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

  it('après un échec de lecture, propose « Réessayer » et garde « Nouvelle liste »', async () => {
    let fail = true;
    await openScreen(
      initialState(),
      (request) =>
        fail && request.method === 'GET' && request.path === '/lists'
          ? new Response(null, { status: 500 })
          : undefined,
      'lists-failed',
    );

    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Nouvelle liste' })).toBeOnTheScreen();

    fail = false;
    await press('Réessayer');

    await screen.findByTestId('lists-content');
    expect(screen.queryByTestId('lists-failed')).toBeNull();
  });

  it('une liste créée apparaît tout de suite, même si la relecture échoue', async () => {
    let created = false;
    await openScreen(initialState(), (request) => {
      if (request.method === 'POST' && request.path === '/lists') {
        created = true;
        return undefined;
      }
      return created && request.method === 'GET' && request.path === '/lists'
        ? new Response(null, { status: 500 })
        : undefined;
    });

    await press('Nouvelle liste');
    await fireEvent.changeText(screen.getByTestId('lists-new-name'), 'Épicerie');
    await fireEvent.press(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => {
      expect(screen.queryByTestId('lists-new-panel')).toBeNull();
    });
    // La relecture a échoué : la ligne créée par la réponse du serveur reste en place.
    await screen.findByText('Épicerie');
    expect(screen.getAllByTestId('lists-row')).toHaveLength(4);
  });

  it('insère la liste créée en tête, juste sous « À faire », avant même la relecture', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    await openScreen(initialState(), (request) => {
      if (request.method === 'GET' && request.path === '/lists') {
        reads += 1;
        // La relecture qui suit la création reste en attente : la place de la ligne créée
        // ne peut alors venir que de l'insertion faite par l'écran lui-même.
        if (reads === 2) return gate.then(() => new Response(null, { status: 500 }));
      }
      return undefined;
    });

    await press('Nouvelle liste');
    await fireEvent.changeText(screen.getByTestId('lists-new-name'), 'Épicerie');
    await fireEvent.press(screen.getByRole('button', { name: 'Créer' }));

    await waitFor(() => {
      expect(screen.queryByTestId('lists-new-panel')).toBeNull();
    });
    // En tête, comme la mettra l'ordre du serveur : la création ne doit ni attendre la
    // relecture pour prendre sa place, ni arriver en fin de liste, ni passer devant « À faire ».
    const labels = () =>
      screen.getAllByTestId('lists-row').map((row) => row.props['accessibilityLabel'] as string);
    expect(labels().slice(0, 2)).toEqual(['À faire, 1 à faire', 'Épicerie, vide']);

    // La relecture échoue : la ligne créée reste à sa place.
    await act(async () => {
      release();
      await gate;
    });
    expect(labels().slice(0, 2)).toEqual(['À faire, 1 à faire', 'Épicerie, vide']);
  });

  it('« Réessayer » efface l’ancien message, remontre le chargement, et n’envoie qu’une lecture', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const requests = await openScreen(
      initialState(),
      (request) => {
        if (request.method === 'GET' && request.path === '/lists') {
          reads += 1;
          if (reads === 1) return new Response(null, { status: 500 });
          return gate.then(() => new Response(null, { status: 500 }));
        }
        return undefined;
      },
      'lists-failed',
    );

    await press('Réessayer');

    // L'ancien message s'efface : l'écran repart du chargement, le bouton disparaît — un
    // second appui ne peut donc rien relancer, une seule lecture doit partir.
    expect(screen.queryByTestId('lists-failed')).toBeNull();
    expect(screen.getByText('Chargement…')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(requests.filter((r) => r.method === 'GET' && r.path === '/lists')).toHaveLength(2);

    await act(async () => {
      release();
      await gate;
    });

    // L'essai échoue encore : le message revient, et toujours deux lectures seulement.
    await screen.findByTestId('lists-failed');
    expect(requests.filter((r) => r.method === 'GET' && r.path === '/lists')).toHaveLength(2);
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

  it('relit les listes quand une réponse de Murphy finit, sans attendre le focus (#277)', async () => {
    const requests = await openScreen();
    const readsOnOpen = requests.filter((r) => r.method === 'GET' && r.path === '/lists').length;

    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(requests.filter((r) => r.method === 'GET' && r.path === '/lists').length).toBe(
        readsOnOpen + 1,
      );
    });
  });

  it('garde les listes affichées quand cette relecture de fond échoue (#277)', async () => {
    let failing = false;
    const requests = await openScreen(initialState(), (request) =>
      failing && request.method === 'GET' && request.path === '/lists'
        ? new Response(JSON.stringify({ error: 'internal', message: 'Panne.' }), {
            status: 500,
            headers: { 'content-type': 'application/json; charset=utf-8' },
          })
        : undefined,
    );
    const readsOnOpen = requests.filter((r) => r.method === 'GET' && r.path === '/lists').length;
    failing = true;

    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(requests.filter((r) => r.method === 'GET' && r.path === '/lists').length).toBe(
        readsOnOpen + 1,
      );
    });

    expect(screen.getByRole('button', { name: /^Courses,/ })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });

  it('une relecture de fond partie avant une création ne fait pas disparaître la liste créée (#342)', async () => {
    let release: ((response: Response) => void) | null = null;
    let holding = false;
    const requests = await openScreen(initialState(), (request) => {
      if (!holding || request.method !== 'GET' || request.path !== '/lists') return undefined;
      holding = false;
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });
    const readsOnOpen = requests.filter((r) => r.method === 'GET' && r.path === '/lists').length;
    // La photo des listes d'avant la création : elle sera rendue après elle.
    const before = {
      lists: initialState().lists.map((l) => ({ ...l, todoCount: 0, itemCount: 0 })),
    };
    holding = true;
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(requests.filter((r) => r.method === 'GET' && r.path === '/lists').length).toBe(
        readsOnOpen + 1,
      );
    });

    await press('Nouvelle liste');
    await fireEvent.changeText(screen.getByTestId('lists-new-name'), 'Épicerie');
    await fireEvent.press(screen.getByRole('button', { name: 'Créer' }));
    await screen.findByText('Épicerie');
    await act(async () => {
      release?.(
        new Response(JSON.stringify(before), {
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
      );
      await Promise.resolve();
    });

    expect(screen.getByText('Épicerie')).toBeOnTheScreen();
    // La relecture ignorée est refaite une fois la création finie : la ligne y est toujours.
    await waitFor(() => {
      expect(screen.getAllByTestId('lists-row')).toHaveLength(4);
    });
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
