import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { pickFromGallery, takePhoto } from '../../src/photos/picker';
import { useSettingsStore } from '../../src/settings/store';
import { useSharedFilesStore } from '../../src/share/store';
import { useConversationStore } from '../../src/state/conversations';
import { json, serve, type Request } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { recipe, recipesHandler, recipesState, type RecipesState } from '../recipesFixtures';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('../../src/photos/picker', () => ({ takePhoto: jest.fn(), pickFromGallery: jest.fn() }));
jest.mock('../../src/photos/prepare', () => ({
  ...jest.requireActual<object>('../../src/photos/prepare'),
  preparePhoto: (uri: string) =>
    Promise.resolve({ uri: uri.replace('origine', 'reduite'), width: 1600, height: 1200 }),
}));
jest.mock('../../src/photos/files', () => ({
  readPhotoBytes: () => Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])),
  deletePhotoFile: jest.fn(),
  deletePickedCopy: jest.fn(),
}));

const fetchMock = jest.mocked(appFetch);

const CURRY = recipe(1, { rating: 5 });
const GRATIN = recipe(2, {
  title: 'Gratin dauphinois',
  prepMinutes: 20,
  cookMinutes: 60,
  servings: 6,
  rating: 4,
  again: true,
  ingredients: [{ quantity: 1.2, unit: 'kg', name: 'pommes de terre', detail: null }],
});
const CAKE = recipe(3, {
  title: 'Gâteau au yaourt de mamie',
  prepMinutes: 10,
  cookMinutes: 35,
  servings: 6,
  category: 'dessert',
  source: { kind: 'photo' },
});

/** Opens the Cuisine page on this notebook; the requests it received come back. */
async function openPage(
  state: RecipesState = recipesState([CURRY, GRATIN, CAKE]),
  override?: (request: Request) => Response | undefined,
): Promise<Request[]> {
  const notebook = recipesHandler(state, override);
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.path.startsWith('/recipes')) return notebook(request);
    // La nouvelle discussion, quand un lien ou une photo y mènent.
    if (request.path === '/conversations') return json({ conversations: [] });
    return json({});
  });
  await renderRouter('./src/app', { initialUrl: '/recipes' });
  await screen.findByTestId('recipes-screen');
  return requests;
}

function listReads(requests: Request[]): string[] {
  return requests
    .filter((request) => request.method === 'GET' && /^\/recipes(\?|$)/u.test(request.path))
    .map((request) => request.path);
}

/** The `index`-th of the elements found, or a failure that says it is missing. */
function nth<T>(found: T[], index: number): T {
  const element = found[index];
  if (element === undefined) throw new Error(`Élément ${String(index)} introuvable`);
  return element;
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
  useSharedFilesStore.setState({ pending: null });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  jest.mocked(pickFromGallery).mockClear();
  jest.mocked(takePhoto).mockClear();
  jest.mocked(pickFromGallery).mockResolvedValue({
    kind: 'picked',
    uris: ['file:///cache/origine-fiche.jpg'],
  });
  jest.mocked(takePhoto).mockResolvedValue({ kind: 'cancelled' });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('page Cuisine', () => {
  it('s’intitule « Cuisine », avec un retour', async () => {
    await openPage();

    expect(screen.getByRole('header', { name: 'Cuisine' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Retour' })).toBeOnTheScreen();
  });

  it('montre les recettes dans l’ordre du serveur, avec leur temps, leurs parts et leurs étoiles', async () => {
    await openPage();

    const rows = await screen.findAllByTestId('recipes-row');
    expect(rows.map((row) => row.props['accessibilityLabel'] as unknown)).toEqual([
      'Curry de poulet au lait de coco, 35 min, 4 parts, 5 étoiles sur 5',
      'Gratin dauphinois, 1 h 20, 6 parts, 4 étoiles sur 5, à refaire',
      'Gâteau au yaourt de mamie, 45 min, 6 parts, Dessert',
    ]);
    expect(screen.getByText('1 h 20')).toBeOnTheScreen();
    // « À refaire » : le filtre, et la marque du gratin.
    expect(screen.getAllByText('À refaire')).toHaveLength(2);
  });

  it('montre l’icône du livre pour une recette sans photo', async () => {
    await openPage();

    expect(
      screen.getAllByTestId('recipes-row-photo-none', { includeHiddenElements: true }),
    ).toHaveLength(3);
  });

  it('réessaie une photo en échec quand la page est relue', async () => {
    await openPage(recipesState([{ ...CURRY, hasPhoto: true }]));
    const photo = await screen.findByTestId('recipes-row-photo', { includeHiddenElements: true });

    await fireEvent(photo, 'error');
    expect(
      screen.getByTestId('recipes-row-photo-none', { includeHiddenElements: true }),
    ).toBeOnTheScreen();

    await press('Favoris');
    expect(
      await screen.findByTestId('recipes-row-photo', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
  });

  it('cherche dans le carnet 300 ms après la dernière frappe', async () => {
    const requests = await openPage();
    await screen.findAllByTestId('recipes-row');

    await fireEvent.changeText(screen.getByLabelText('Chercher une recette'), 'pomme');
    await act(async () => {
      jest.advanceTimersByTime(299);
      await Promise.resolve();
    });
    expect(listReads(requests)).toEqual(['/recipes']);

    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getAllByTestId('recipes-row')).toHaveLength(1);
    });
    expect(listReads(requests)).toEqual(['/recipes', '/recipes?query=pomme']);
    expect(screen.getByText('Gratin dauphinois')).toBeOnTheScreen();
  });

  it('combine les filtres, qui se rallument et s’éteignent d’un appui', async () => {
    const requests = await openPage();
    await screen.findAllByTestId('recipes-row');

    await press('Favoris');
    await press('À refaire');
    await waitFor(() => {
      expect(listReads(requests)).toContain('/recipes?favorites=true&again=true');
    });
    expect(screen.getByRole('button', { name: 'Favoris' })).toBeSelected();
    await waitFor(() => {
      expect(screen.getAllByTestId('recipes-row')).toHaveLength(1);
    });

    await press('À refaire');
    await press('≤ 30 min');
    await press('Dessert');
    await waitFor(() => {
      expect(listReads(requests)).toContain(
        '/recipes?category=dessert&favorites=true&maxMinutes=30',
      );
    });
  });

  it('un seul type de plat à la fois', async () => {
    const requests = await openPage();
    await screen.findAllByTestId('recipes-row');

    await press('Dessert');
    await press('Plat');

    await waitFor(() => {
      expect(listReads(requests).at(-1)).toBe('/recipes?category=main');
    });
    expect(screen.getByRole('button', { name: 'Dessert' })).not.toBeSelected();
  });

  it('dit que rien ne correspond quand les filtres ne trouvent rien', async () => {
    await openPage();
    await screen.findAllByTestId('recipes-row');

    await press('Boisson');

    expect(await screen.findByText('Aucune recette ne correspond.')).toBeOnTheScreen();
  });

  it('montre le carnet vide, et ses façons d’ajouter', async () => {
    await openPage(recipesState([]));

    expect(await screen.findByText('Ton carnet est vide')).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Demande une idée de plat à Murphy, envoie-lui le lien d’une recette ou une photo, ou écris-la toi-même avec +.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Ajouter une recette' })).toBeOnTheScreen();
  });

  it('dit l’échec de la lecture, puis réessaie', async () => {
    let fail = true;
    await openPage(undefined, (request) =>
      fail && request.path === '/recipes'
        ? json({ error: { code: 'internal', message: 'Le serveur a eu un problème.' } }, 500)
        : undefined,
    );

    expect(await screen.findByTestId('recipes-failed')).toBeOnTheScreen();
    fail = false;
    await press('Réessayer');

    expect(await screen.findAllByTestId('recipes-row')).toHaveLength(3);
  });

  it('une ligne ouvre sa recette', async () => {
    await openPage();

    await fireEvent.press(nth(await screen.findAllByTestId('recipes-row'), 1));

    expect(await screen.findByTestId('recipe-screen')).toBeOnTheScreen();
    expect(await screen.findByRole('header', { name: 'Gratin dauphinois' })).toBeOnTheScreen();
  });

  it('le + propose « À la main », qui ouvre le formulaire', async () => {
    await openPage();

    await press('Ajouter une recette');
    expect(screen.getByTestId('recipes-add-sheet')).toBeOnTheScreen();
    await press('À la main');

    expect(await screen.findByTestId('recipe-edit-screen')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Nouvelle recette' })).toBeOnTheScreen();
  });

  it('« Depuis un lien » ouvre une nouvelle discussion, le message prêt mais pas envoyé', async () => {
    const requests = await openPage();

    await press('Ajouter une recette');
    await press('Depuis un lien');

    expect(await screen.findByTestId('home-screen')).toBeOnTheScreen();
    await waitFor(() => {
      expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue(
        'Garde cette recette ',
      );
    });
    expect(requests.some((request) => request.path.endsWith('/messages'))).toBe(false);
  });

  it('« Depuis une photo » prend la photo dans la galerie, puis ouvre la discussion avec elle', async () => {
    await openPage();

    await press('Ajouter une recette');
    await press('Depuis une photo');
    await press('Choisir dans la galerie');

    expect(pickFromGallery).toHaveBeenCalledWith(1);
    expect(await screen.findByTestId('home-screen')).toBeOnTheScreen();
    await waitFor(() => {
      expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue(
        'Garde cette recette',
      );
    });
    expect(
      await screen.findByRole('button', { name: 'Photo 1 sur 1, la voir en grand' }),
    ).toBeOnTheScreen();
  });

  it('l’appareil photo refusé le dit, sans ouvrir de discussion', async () => {
    jest.mocked(takePhoto).mockResolvedValue({ kind: 'denied' });
    await openPage();

    await press('Ajouter une recette');
    await press('Depuis une photo');
    await press('Prendre une photo');

    expect(await screen.findByText('Murphy n’a pas accès à l’appareil photo.')).toBeOnTheScreen();
    expect(useSharedFilesStore.getState().pending).toBeNull();
  });

  it('dit l’échec de l’appareil photo, sans ouvrir de discussion', async () => {
    jest.mocked(takePhoto).mockRejectedValue(new Error('caméra indisponible'));
    await openPage();

    await press('Ajouter une recette');
    await press('Depuis une photo');
    await press('Prendre une photo');

    expect(await screen.findByText('Cette photo n’a pas pu être préparée.')).toBeOnTheScreen();
    expect(useSharedFilesStore.getState().pending).toBeNull();
  });

  it('une photo annulée laisse la page telle quelle', async () => {
    await openPage();

    await press('Ajouter une recette');
    await press('Depuis une photo');
    await press('Prendre une photo');

    expect(takePhoto).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('recipes-screen')).toBeOnTheScreen();
    expect(useSharedFilesStore.getState().pending).toBeNull();
  });
});
