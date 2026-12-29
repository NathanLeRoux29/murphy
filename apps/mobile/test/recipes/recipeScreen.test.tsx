import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { pickFromGallery, takePhoto } from '../../src/photos/picker';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors } from '../../src/theme';
import { json, serve, type Request } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import {
  recipe,
  recipeId,
  recipesHandler,
  recipesState,
  type RecipesState,
} from '../recipesFixtures';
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
const CURRY = recipe(1);

/** Opens `url` on this notebook; the requests it received come back. */
async function open(
  url = `/recipes/${CURRY.id}`,
  state: RecipesState = recipesState([CURRY]),
  override?: (request: Request) => Response | undefined,
): Promise<Request[]> {
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, recipesHandler(state, override));
  await renderRouter('./src/app', { initialUrl: url });
  return requests;
}

async function openRecipe(
  state?: RecipesState,
  override?: (request: Request) => Response | undefined,
): Promise<Request[]> {
  const requests = await open(undefined, state, override);
  await screen.findByTestId('recipe-content');
  return requests;
}

function writes(requests: Request[]): { method: string; path: string; body: unknown }[] {
  return requests
    .filter((request) => request.method !== 'GET')
    .map(({ method, path, body }) => ({ method, path, body }));
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

function quantities(): string[] {
  return screen
    .getAllByTestId('recipe-quantity')
    .map((node) => (node.props['children'] as string | undefined) ?? '');
}

function colorOf(node: { props: { style?: unknown } } | undefined): unknown {
  return StyleSheet.flatten(node?.props.style as StyleProp<TextStyle>)?.color;
}

/** The `index`-th of the elements found, or a failure that says it is missing. */
function nth<T>(found: T[], index: number): T {
  const element = found[index];
  if (element === undefined) throw new Error(`Élément ${String(index)} introuvable`);
  return element;
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  jest.mocked(pickFromGallery).mockClear();
  jest.mocked(takePhoto).mockClear();
  jest.mocked(pickFromGallery).mockResolvedValue({
    kind: 'picked',
    uris: ['file:///cache/origine-plat.jpg'],
  });
  jest.mocked(takePhoto).mockResolvedValue({ kind: 'denied' });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('écran d’une recette', () => {
  it('montre la recette : titre, temps, type, origine, ingrédients et étapes', async () => {
    await openRecipe();

    expect(screen.getByRole('header', { name: CURRY.title })).toBeOnTheScreen();
    expect(screen.getByText('15 min + 20 min de cuisson')).toBeOnTheScreen();
    expect(screen.getByText('Plat')).toBeOnTheScreen();
    expect(screen.getByText('Depuis exemple-recettes.fr · gardée le 12 déc.')).toBeOnTheScreen();
    expect(quantities()).toEqual(['600 g', '40 cl', '2', '2 c. à s.', '']);
    expect(screen.getByText('sel, poivre · selon ton goût')).toBeOnTheScreen();
    expect(screen.getByText(nth(CURRY.steps, 1).text)).toBeOnTheScreen();
    // Les durées lues dans les étapes.
    expect(screen.getByText('5 min')).toBeOnTheScreen();
    expect(screen.getByText('20 min')).toBeOnTheScreen();
    // Sans photo, l'icône du livre.
    expect(
      screen.getByTestId('recipe-photo-none', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
  });

  it('garde « Cuisiner » en bas de l’écran, qui ouvre le mode cuisine aux parts choisies (#588)', async () => {
    await openRecipe();
    // Hors de la liste qui défile : toujours visible.
    expect(
      within(screen.getByTestId('recipe-content')).queryByRole('button', { name: 'Cuisiner' }),
    ).toBeNull();

    await press('Une part de moins');
    await press('Cuisiner');

    expect(await screen.findByText(`${CURRY.title} · 3 parts`)).toBeOnTheScreen();
  });

  it('recalcule les quantités pour les parts choisies, en violet, sans toucher à la recette', async () => {
    const requests = await openRecipe();
    expect(screen.getByText('4 parts')).toBeOnTheScreen();

    await press('Une part de moins');
    await press('Une part de moins');

    expect(screen.getByText('2 parts')).toBeOnTheScreen();
    expect(quantities()).toEqual(['300 g', '20 cl', '1', '1 c. à s.', '']);
    const [poulet] = screen.getAllByTestId('recipe-quantity');
    expect(colorOf(poulet)).toBe(colors.accent);
    expect(writes(requests)).toEqual([]);
  });

  it('ne met en violet que les quantités qui changent une fois arrondies', async () => {
    await openRecipe(
      recipesState([
        recipe(1, {
          ingredients: [
            { quantity: 1, unit: 'c. à s.', name: 'curry en poudre', detail: null },
            { quantity: 600, unit: 'g', name: 'blancs de poulet', detail: null },
          ],
        }),
      ]),
    );

    await press('Une part de moins');

    expect(quantities()).toEqual(['1 c. à s.', '450 g']);
    const [curry, poulet] = screen.getAllByTestId('recipe-quantity');
    expect(colorOf(curry)).not.toBe(colors.accent);
    expect(colorOf(poulet)).toBe(colors.accent);
  });

  it('garde les parts entre 1 et 50', async () => {
    await openRecipe(recipesState([recipe(1, { servings: 1 })]));

    expect(screen.getByRole('button', { name: 'Une part de moins' })).toBeDisabled();
    await press('Une part de plus');
    expect(screen.getByText('2 parts')).toBeOnTheScreen();
    expect(quantities()[0]).toBe('1200 g');
  });

  it('donne des étoiles d’un appui, et les retire en touchant la même', async () => {
    const requests = await openRecipe();

    await press('3 étoiles');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '3 étoiles' })).toBeSelected();
    });
    await press('3 étoiles');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '3 étoiles' })).not.toBeSelected();
    });
    expect(writes(requests)).toEqual([
      { method: 'PUT', path: `/recipes/${CURRY.id}`, body: { rating: 3 } },
      { method: 'PUT', path: `/recipes/${CURRY.id}`, body: { rating: null } },
    ]);
  });

  it('met « à refaire » d’un appui', async () => {
    const requests = await openRecipe();

    await press('À refaire');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'À refaire' })).toBeSelected();
    });
    expect(writes(requests)).toEqual([
      { method: 'PUT', path: `/recipes/${CURRY.id}`, body: { again: true } },
    ]);
  });

  it('dit l’échec d’un changement, et garde ce qui était', async () => {
    await openRecipe(undefined, (request) =>
      request.method === 'PUT'
        ? json({ error: { code: 'internal', message: 'Le serveur a eu un problème.' } }, 500)
        : undefined,
    );

    await press('À refaire');

    expect(await screen.findByTestId('recipe-error')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'À refaire' })).not.toBeSelected();
  });

  it('écrit la remarque dans un panneau', async () => {
    const requests = await openRecipe();

    await press('Ajouter une remarque');
    await fireEvent.changeText(
      screen.getByLabelText('Ta remarque'),
      'Un peu moins de curry, et des épinards.',
    );
    await press('Enregistrer');

    expect(await screen.findByText('Un peu moins de curry, et des épinards.')).toBeOnTheScreen();
    expect(screen.queryByTestId('recipe-note-panel')).toBeNull();
    expect(writes(requests)).toEqual([
      {
        method: 'PUT',
        path: `/recipes/${CURRY.id}`,
        body: { note: 'Un peu moins de curry, et des épinards.' },
      },
    ]);
  });

  it('une remarque écrite se modifie en la touchant', async () => {
    await openRecipe(recipesState([recipe(1, { note: 'Moins de curry.' })]));

    await press('Ta remarque : Moins de curry.');

    expect(screen.getByLabelText('Ta remarque')).toHaveDisplayValue('Moins de curry.');
  });

  it('« Ta photo » envoie la photo choisie, qui remplace l’icône', async () => {
    const requests = await openRecipe();

    await press('Ta photo');
    await press('Choisir dans la galerie');

    expect(await screen.findByTestId('recipe-photo')).toBeOnTheScreen();
    expect(screen.queryByTestId('recipe-photo-sheet')).toBeNull();
    const sent = requests.find((request) => request.path === `/recipes/${CURRY.id}/photo`);
    expect(sent?.method).toBe('PUT');
    expect(sent?.bytes).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
  });

  it('« Ta photo » dit que l’appareil photo est refusé', async () => {
    await openRecipe();

    await press('Ta photo');
    await press('Prendre une photo');

    expect(await screen.findByText('Murphy n’a pas accès à l’appareil photo.')).toBeOnTheScreen();
  });

  it('« Ta photo » dit l’échec de la galerie', async () => {
    jest.mocked(pickFromGallery).mockRejectedValue(new Error('galerie indisponible'));
    await openRecipe();

    await press('Ta photo');
    await press('Choisir dans la galerie');

    expect(await screen.findByText('Cette photo n’a pas pu être préparée.')).toBeOnTheScreen();
    expect(screen.getByTestId('recipe-photo-sheet')).toBeOnTheScreen();
  });

  it('retire la photo du plat', async () => {
    const requests = await openRecipe(recipesState([recipe(1, { hasPhoto: true })]));
    expect(screen.getByTestId('recipe-photo')).toBeOnTheScreen();

    await press('Ta photo');
    await press('Retirer la photo');

    expect(
      await screen.findByTestId('recipe-photo-none', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
    expect(writes(requests)).toEqual([
      { method: 'DELETE', path: `/recipes/${CURRY.id}/photo`, body: undefined },
    ]);
  });

  it('le crayon et « Modifier » ouvrent le formulaire de la recette', async () => {
    await openRecipe();

    await press('Modifier la recette');

    expect(await screen.findByTestId('recipe-edit-screen')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Modifier la recette' })).toBeOnTheScreen();
  });

  it('« Supprimer » demande une confirmation, puis revient à la page sans la recette', async () => {
    const state = recipesState([CURRY, recipe(2, { title: 'Gratin dauphinois' })]);
    const requests = await open('/recipes', state);
    await fireEvent.press(nth(await screen.findAllByTestId('recipes-row'), 0));
    await screen.findByTestId('recipe-content');

    await press('Supprimer');
    const panel = screen.getByTestId('recipe-delete-panel');
    expect(
      within(panel).getByText(
        `Supprimer « ${CURRY.title} » ? La recette et sa photo seront effacées.`,
      ),
    ).toBeOnTheScreen();
    await fireEvent.press(within(panel).getByRole('button', { name: 'Supprimer' }));

    expect(await screen.findByTestId('recipes-screen')).toBeOnTheScreen();
    await waitFor(() => {
      expect(screen.getAllByTestId('recipes-row')).toHaveLength(1);
    });
    expect(writes(requests)).toEqual([
      { method: 'DELETE', path: `/recipes/${CURRY.id}`, body: undefined },
    ]);
  });

  it('« Annuler » garde la recette', async () => {
    const requests = await openRecipe();

    await press('Supprimer');
    await press('Annuler');

    expect(screen.queryByTestId('recipe-delete-panel')).toBeNull();
    expect(writes(requests)).toEqual([]);
  });

  it('dit qu’une recette est introuvable', async () => {
    await open(`/recipes/${recipeId(9)}`);

    expect(await screen.findByText('Recette introuvable.')).toBeOnTheScreen();
  });

  it('relit la recette en revenant sur l’écran', async () => {
    const state = recipesState([CURRY]);
    const requests = await openRecipe(state);
    await press('Modifier la recette');
    await screen.findByTestId('recipe-edit-screen');
    state.recipes[0] = { ...CURRY, title: 'Curry du dimanche' };

    await act(async () => {
      await press('Fermer sans garder');
    });

    expect(await screen.findByRole('header', { name: 'Curry du dimanche' })).toBeOnTheScreen();
    expect(requests.filter((request) => request.path === `/recipes/${CURRY.id}`).length).toBe(3);
  });
});
