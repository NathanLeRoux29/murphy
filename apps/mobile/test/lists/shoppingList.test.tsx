import { File } from 'expo-file-system';
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { shoppingListCopy, shoppingListCopyFile } from '../../src/lists/shoppingCopy';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { serve, type Request } from '../fakeServer';
import { item, itemId, list, listsServer, stateOf, type ListsState } from '../listsFixtures';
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
const DIY = list(2, 'Bricolage', '2026-12-07T10:00:00.000Z');

/** The list of the mockup, section 3: by aisle, an item without one, a checked one. */
function initialState(): ListsState {
  return stateOf(
    [COURSES, DIY],
    [
      item(10, COURSES.id, '600 g blancs de poulet', false, null, 'butcher'),
      item(11, COURSES.id, '3 oignons', false, null, 'produce'),
      item(12, COURSES.id, 'Dentifrice', false, null, 'hygiene'),
      item(13, COURSES.id, 'Bananes'),
      item(14, COURSES.id, '120 g roquette', false, null, 'produce'),
      item(15, COURSES.id, 'Piles AA', true, '2026-12-08T11:00:00.000Z'),
      item(20, DIY.id, 'Vis', false, null, 'home'),
      item(21, DIY.id, 'Colle'),
    ],
  );
}

/** Opens the screen of `id` on this fake server; the requests it received come back. */
async function openList(
  id: string,
  override?: Parameters<typeof listsServer>[2],
  state: ListsState = initialState(),
  awaitContent = 'list-content',
): Promise<Request[]> {
  let requests!: Request[];
  listsServer(
    (handler) => {
      requests = serve(fetchMock, BASE, handler);
    },
    state,
    override,
  );
  await renderRouter('./src/app', { initialUrl: `/lists/${id}` });
  await screen.findByTestId(awaitContent);
  return requests;
}

/** The aisles of the screen and their items, in order. */
function shownAisles(): { label: string; items: string[] }[] {
  return screen.getAllByTestId('list-aisle').map((group) => ({
    label: within(group).getByRole('header').props['children'] as string,
    items: within(group)
      .getAllByRole('checkbox')
      .map((row) => row.props['accessibilityLabel'] as string),
  }));
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

function itemPatches(requests: Request[]): unknown[] {
  return requests
    .filter(
      (r) =>
        r.method === 'PATCH' && /\/items\/[^/]+$/u.test(r.path) && !r.path.endsWith('/checked'),
    )
    .map((r) => r.body);
}

const offline = () => {
  throw new TypeError('Network request failed');
};

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
  useConversationStore.setState({ connectivity: 'online' });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  for (const file of [shoppingListCopyFile(), new File(`${shoppingListCopyFile().uri}.tmp`)]) {
    if (file.exists) file.delete();
  }
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('liste « Courses » par rayon (#601)', () => {
  it('range les à faire par rayon, dans l’ordre du magasin, ceux sans rayon en dernier', async () => {
    await openList(COURSES.id);

    expect(shownAisles()).toEqual([
      { label: 'Fruits et légumes', items: ['3 oignons', '120 g roquette'] },
      { label: 'Boucherie', items: ['600 g blancs de poulet'] },
      { label: 'Hygiène', items: ['Dentifrice'] },
      { label: 'Sans rayon', items: ['Bananes'] },
    ]);
  });

  it('laisse les cochés en bas, sous « Cochés (N) », hors des rayons', async () => {
    await openList(COURSES.id);

    expect(screen.getByText('Cochés (1)')).toBeOnTheScreen();
    expect(shownAisles().flatMap((group) => group.items)).not.toContain('Piles AA');
    expect(screen.getByRole('checkbox', { name: 'Piles AA' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('checkbox', { name: '3 oignons' }));

    await waitFor(() => {
      expect(screen.getByText('Cochés (2)')).toBeOnTheScreen();
    });
    expect(shownAisles()[0]).toEqual({ label: 'Fruits et légumes', items: ['120 g roquette'] });
  });

  it('ne range que la liste nommée « Courses » : les autres restent comme avant', async () => {
    await openList(DIY.id);

    expect(screen.queryAllByTestId('list-aisle')).toHaveLength(0);
    expect(screen.getByRole('checkbox', { name: 'Vis' })).toBeOnTheScreen();
  });

  it('la liste « courses », sans casse ni accents, est rangée aussi', async () => {
    const state = initialState();
    state.lists = state.lists.map((one) =>
      one.id === COURSES.id ? { ...one, name: 'COURSES' } : one,
    );

    await openList(COURSES.id, undefined, state);

    expect(screen.getAllByTestId('list-aisle')).toHaveLength(4);
  });

  it('sans aucun rayon, la liste « Courses » s’affiche comme avant, sans « Sans rayon »', async () => {
    await openList(
      COURSES.id,
      undefined,
      stateOf([COURSES], [item(10, COURSES.id, 'Lait'), item(11, COURSES.id, 'Pain')]),
    );

    expect(screen.queryAllByTestId('list-aisle')).toHaveLength(0);
    expect(screen.queryByText('Sans rayon')).toBeNull();
  });

  it('« Modifier » montre les puces de rayon et change le rayon de l’élément', async () => {
    const requests = await openList(COURSES.id);
    await fireEvent(screen.getByTestId(`list-item-${itemId(13)}`), 'longPress');
    await press('Modifier');

    expect(screen.getByText('Rayon')).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Sans rayon' }).props['accessibilityState'],
    ).toMatchObject({ selected: true });

    await press('Fruits et légumes');
    expect(
      screen.getByRole('button', { name: 'Fruits et légumes' }).props['accessibilityState'],
    ).toMatchObject({ selected: true });
    await press('Enregistrer');

    await waitFor(() => {
      expect(screen.queryByTestId('list-item-panel')).toBeNull();
    });
    expect(itemPatches(requests)).toEqual([{ text: 'Bananes', aisle: 'produce' }]);
    expect(shownAisles()[0]).toEqual({
      label: 'Fruits et légumes',
      // Chaque rayon garde l'ordre de la liste.
      items: ['3 oignons', 'Bananes', '120 g roquette'],
    });
    expect(screen.queryByText('Sans rayon')).toBeNull();
  });

  it('« Sans rayon » retire le rayon ; un rayon inchangé n’est pas renvoyé', async () => {
    const requests = await openList(COURSES.id);
    await fireEvent(screen.getByTestId(`list-item-${itemId(12)}`), 'longPress');
    await press('Modifier');
    await press('Sans rayon');
    await press('Enregistrer');
    await waitFor(() => {
      expect(screen.queryByTestId('list-item-panel')).toBeNull();
    });

    await fireEvent(screen.getByTestId(`list-item-${itemId(11)}`), 'longPress');
    await press('Modifier');
    await fireEvent.changeText(screen.getByTestId('list-item-text'), '4 oignons');
    await press('Enregistrer');
    await waitFor(() => {
      expect(screen.queryByTestId('list-item-panel')).toBeNull();
    });

    expect(itemPatches(requests)).toEqual([
      { text: 'Dentifrice', aisle: null },
      { text: '4 oignons' },
    ]);
  });

  it('les autres listes n’ont pas de puces de rayon', async () => {
    await openList(DIY.id);
    await fireEvent(screen.getByTestId(`list-item-${itemId(21)}`), 'longPress');
    await press('Modifier');

    expect(screen.queryByText('Rayon')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sans rayon' })).toBeNull();
  });
});

describe('copie hors connexion de la liste « Courses » (#601)', () => {
  it('garde la liste « Courses » sur le téléphone à chaque lecture, pas les autres', async () => {
    await openList(DIY.id);
    await openList(COURSES.id);

    await waitFor(async () => {
      expect((await shoppingListCopy.read())?.value.items).toHaveLength(6);
    });
    expect((await shoppingListCopy.read())?.value.list.id).toBe(COURSES.id);
  });

  it('sans réseau, montre la copie gardée, avec le bandeau et l’heure de la copie', async () => {
    await shoppingListCopy.keep(shoppingListCopy.startRead(), {
      list: COURSES,
      items: [item(11, COURSES.id, '3 oignons', false, null, 'produce')],
    });

    await openList(COURSES.id, offline);

    expect(await screen.findByTestId('offline-band')).toHaveTextContent(
      /^Hors connexion · liste gardée/u,
    );
    expect(shownAisles()).toEqual([{ label: 'Fruits et légumes', items: ['3 oignons'] }]);
  });

  it('sans réseau ni copie de cette liste, dit l’échec comme avant', async () => {
    await shoppingListCopy.keep(shoppingListCopy.startRead(), {
      list: COURSES,
      items: [],
    });

    await openList(DIY.id, offline, initialState(), 'list-failed');

    expect(screen.getByTestId('list-failed')).toBeOnTheScreen();
  });

  it('sans réseau, la page des listes ouvre encore la copie de « Courses »', async () => {
    await shoppingListCopy.keep(shoppingListCopy.startRead(), {
      list: COURSES,
      items: [
        item(11, COURSES.id, '3 oignons', false, null, 'produce'),
        item(15, COURSES.id, 'Piles AA', true, '2026-12-08T11:00:00.000Z'),
      ],
    });
    listsServer((handler) => serve(fetchMock, BASE, handler), initialState(), offline);
    await renderRouter('./src/app', { initialUrl: '/lists' });

    expect(await screen.findByTestId('offline-band')).toBeOnTheScreen();
    expect(screen.getByText('Les autres listes s’afficheront avec le réseau.')).toBeOnTheScreen();
    await press('Courses, 1 à faire');

    expect(await screen.findByTestId('list-content')).toBeOnTheScreen();
    expect(screen.getByRole('checkbox', { name: '3 oignons' })).toBeOnTheScreen();
  });
});
