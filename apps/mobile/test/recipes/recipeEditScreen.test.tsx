import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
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

const fetchMock = jest.mocked(appFetch);
const CURRY = recipe(1);

async function open(
  url: string,
  state: RecipesState = recipesState([CURRY]),
  override?: (request: Request) => Response | undefined,
): Promise<Request[]> {
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, recipesHandler(state, override));
  await renderRouter('./src/app', { initialUrl: url });
  await screen.findByTestId('recipe-edit-screen');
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

async function write(label: string, text: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText(label), text);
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
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('formulaire d’une nouvelle recette', () => {
  it('s’intitule « Nouvelle recette », 4 parts et un plat d’avance', async () => {
    await open('/recipes/edit');

    expect(screen.getByRole('header', { name: 'Nouvelle recette' })).toBeOnTheScreen();
    expect(screen.getByLabelText('Parts')).toHaveDisplayValue('4');
    expect(screen.getByRole('button', { name: 'Plat' })).toBeSelected();
  });

  it('montre comment chaque ingrédient est compris, et les minuteurs lus dans les étapes', async () => {
    await open('/recipes/edit');

    await write('Ingrédients, un par ligne', '250 g de farine\n4 œufs\n\nsel');
    await write('Étapes, une par ligne', 'Mélanger.\nCuire 2 min de chaque côté.');

    expect(screen.getByTestId('recipe-edit-parsed')).toHaveTextContent(
      'Compris : 250 · g · farine, 4 · œufs, sel',
    );
    expect(screen.getByTestId('recipe-edit-timers')).toHaveTextContent(
      'Minuteurs : étape 2 · 2 min',
    );
  });

  it('garde la recette, puis ouvre son écran', async () => {
    const requests = await open('/recipes/edit');

    await write('Titre', 'Crêpes');
    await write('Préparation (min)', '10');
    await write('Cuisson (min)', '20');
    await press('Dessert');
    await write('Ingrédients, un par ligne', '250 g de farine\n4 œufs');
    await write('Étapes, une par ligne', 'Mélanger.\nCuire 2 min de chaque côté.');
    await press('Garder');

    expect(await screen.findByTestId('recipe-content')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Crêpes' })).toBeOnTheScreen();
    expect(writes(requests)).toEqual([
      {
        method: 'POST',
        path: '/recipes',
        body: {
          title: 'Crêpes',
          servings: 4,
          prepMinutes: 10,
          cookMinutes: 20,
          category: 'dessert',
          ingredients: [
            { quantity: 250, unit: 'g', name: 'farine', detail: null },
            { quantity: 4, unit: null, name: 'œufs', detail: null },
          ],
          steps: [
            { text: 'Mélanger.', durationSeconds: null },
            { text: 'Cuire 2 min de chaque côté.', durationSeconds: 120 },
          ],
        },
      },
    ]);
  });

  it('dit ce qui manque, sans rien envoyer', async () => {
    const requests = await open('/recipes/edit');

    await press('Garder');

    expect(screen.getByTestId('recipe-edit-error')).toHaveTextContent(
      'Donne un titre à la recette.',
    );
    expect(writes(requests)).toEqual([]);
  });

  it('dit le refus du serveur', async () => {
    await open('/recipes/edit', undefined, (request) =>
      request.method === 'POST'
        ? json({ error: { code: 'conflict', message: 'Le carnet est plein : 500 recettes.' } }, 409)
        : undefined,
    );

    await write('Titre', 'Crêpes');
    await write('Ingrédients, un par ligne', 'farine');
    await write('Étapes, une par ligne', 'Mélanger.');
    await press('Garder');

    expect(await screen.findByText('Le carnet est plein : 500 recettes.')).toBeOnTheScreen();
    expect(screen.getByTestId('recipe-edit-screen')).toBeOnTheScreen();
  });
});

describe('formulaire d’une recette à modifier', () => {
  it('reprend la recette, et la renvoie entière, les lignes inchangées gardées telles quelles', async () => {
    const state = recipesState([CURRY]);
    const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, recipesHandler(state));
    await renderRouter('./src/app', { initialUrl: `/recipes/${CURRY.id}` });
    await screen.findByTestId('recipe-content');
    await press('Modifier la recette');
    await screen.findByTestId('recipe-edit-screen');

    expect(screen.getByRole('header', { name: 'Modifier la recette' })).toBeOnTheScreen();
    await waitFor(() => {
      expect(screen.getByLabelText('Titre')).toHaveDisplayValue(CURRY.title);
    });
    expect(screen.getByLabelText('Ingrédients, un par ligne')).toHaveDisplayValue(
      '600 g blancs de poulet\n40 cl lait de coco\n2 oignons\n2 c. à s. curry en poudre\nsel, poivre, selon ton goût',
    );
    await write('Titre', 'Curry du dimanche');
    await press('Garder');

    expect(await screen.findByRole('header', { name: 'Curry du dimanche' })).toBeOnTheScreen();
    expect(screen.queryByTestId('recipe-edit-screen')).toBeNull();
    expect(writes(requests)).toEqual([
      {
        method: 'PUT',
        path: `/recipes/${CURRY.id}`,
        body: {
          title: 'Curry du dimanche',
          servings: 4,
          prepMinutes: 15,
          cookMinutes: 20,
          category: 'main',
          ingredients: CURRY.ingredients,
          steps: CURRY.steps,
        },
      },
    ]);
  });

  it('montre ce qui sera gardé des lignes inchangées, pas une nouvelle lecture', async () => {
    await open(`/recipes/edit?id=${CURRY.id}`);
    await waitFor(() => {
      expect(screen.getByLabelText('Titre')).toHaveDisplayValue(CURRY.title);
    });

    expect(screen.getByTestId('recipe-edit-parsed')).toHaveTextContent(
      /, sel, poivre · selon ton goût$/u,
    );
    expect(screen.getByTestId('recipe-edit-timers')).toHaveTextContent(
      'Minuteurs : étape 2 · 5 min, étape 3 · 20 min',
    );
  });

  it('dit qu’une recette à modifier est introuvable', async () => {
    await open(`/recipes/edit?id=${recipe(9).id}`);

    expect(await screen.findByText('Recette introuvable.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Garder' })).toBeNull();
  });
});
