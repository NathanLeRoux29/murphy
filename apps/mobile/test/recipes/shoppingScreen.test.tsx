import type { MealShoppingResponse, ShoppingNeedResponse } from '@murphy/shared';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { AccessibilityInfo, StyleSheet, type StyleProp, type TextStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { NOTICE_MS } from '../../src/components/Notice';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useNoticeStore } from '../../src/state/notice';
import { hang, json, serve, type Request } from '../fakeServer';
import { item, list, listsServer, stateOf } from '../listsFixtures';
import { mealsHandler, mealsState, recipeSlot } from '../mealsFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { recipe, recipesHandler, recipesState } from '../recipesFixtures';
import { resetSecureStore, seedSettings, TEST_SETTINGS } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);

/** Tuesday 29 December 2026, 14:00 on the phone (Kiritimati, UTC+14). */
const PHONE_NOW = new Date('2026-12-29T00:00:00.000Z');
const TODAY = '2026-12-29';

const CURRY = recipe(1, { title: 'Curry de poulet' });
const QUICHE = recipe(2, { title: 'Quiche lorraine' });

const COURSES = list(50, 'Courses');

function need(
  quantity: number | null,
  unit: string | null,
  name: string,
  aisle: ShoppingNeedResponse['aisle'],
  from: string[],
  staple = false,
): ShoppingNeedResponse {
  return { quantity, unit, name, aisle, from, staple };
}

/** The needs of the mockup, section 3, as the server gives them (not grouped). */
const NEEDS: ShoppingNeedResponse[] = [
  need(600, 'g', 'blancs de poulet', 'butcher', ['Curry de poulet']),
  need(3, null, 'oignons', 'produce', ['Curry de poulet', 'Quiche lorraine']),
  need(4, null, 'œufs', 'dairy', ['Quiche lorraine']),
  need(1, 'c. à s.', 'curry en poudre', 'grocery', ['Curry de poulet'], true),
  need(200, 'g', 'lardons', 'butcher', ['Quiche lorraine']),
  need(45, 'cl', 'crème fraîche', 'dairy', ['Curry de poulet', 'Quiche lorraine']),
  need(null, null, 'sel', 'grocery', ['Curry de poulet', 'Quiche lorraine'], true),
  need(1, null, 'bouquet garni', null, ['Curry de poulet']),
];

function shoppingOf(
  start: string,
  from: string,
  needs: ShoppingNeedResponse[] = NEEDS,
): MealShoppingResponse {
  return { start, from: from < start ? start : from, meals: 5, needs };
}

interface Setup {
  /** The needs the server gives, read at each request: the mockup's by default. */
  needs?: () => ShoppingNeedResponse[];
  shopping?: (request: Request) => Response | Promise<Response> | undefined;
}

/** Serves the meals, the notebook, the lists and the shopping; the requests come back. */
function serveAll({ shopping, needs }: Setup = {}): Request[] {
  const week = mealsHandler(
    mealsState(
      [recipeSlot(1, TODAY, 'dinner', CURRY, 2), recipeSlot(2, '2026-12-31', 'lunch', QUICHE)],
      [CURRY, QUICHE],
    ),
    TODAY,
  );
  const notebook = recipesHandler(recipesState([CURRY, QUICHE]));
  let lists: ((request: Request) => Response | Promise<Response>) | undefined;
  listsServer(
    (handler) => {
      lists = handler;
      return [];
    },
    stateOf([COURSES], [item(51, COURSES.id, '500 g farine')]),
  );
  return serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    const url = new URL(`http://x${request.path}`);
    if (url.pathname === '/meals/shopping') {
      const forced = shopping?.(request);
      if (forced !== undefined) return forced;
      if (request.method === 'GET') {
        return json(
          shoppingOf(
            url.searchParams.get('start') ?? '',
            url.searchParams.get('from') ?? '',
            needs?.(),
          ),
        );
      }
      return json({ listId: COURSES.id, added: 6, updated: 1 });
    }
    if (request.path.startsWith('/meals')) return week(request);
    if (request.path.startsWith('/recipes')) return notebook(request);
    if (request.path.startsWith('/lists')) return lists?.(request) ?? json({});
    if (request.path === '/conversations') return json({ conversations: [] });
    return json({});
  });
}

function shoppingReads(requests: Request[]): string[] {
  return requests
    .filter((request) => request.method === 'GET' && request.path.startsWith('/meals/shopping'))
    .map((request) => request.path);
}

function shoppingWrites(requests: Request[]): unknown[] {
  return requests
    .filter((request) => request.method === 'POST' && request.path === '/meals/shopping')
    .map((request) => request.body);
}

/** Opens the screen at `url`. */
async function openShopping(url: string, setup: Setup = {}): Promise<Request[]> {
  const requests = serveAll(setup);
  jest.setSystemTime(PHONE_NOW);
  await renderRouter('./src/app', { initialUrl: url });
  await screen.findByTestId('shopping-screen');
  return requests;
}

/** Opens the tab Semaine of the Cuisine page, then « Faire les courses ». */
async function openFromWeek(setup: Setup = {}): Promise<Request[]> {
  const requests = serveAll(setup);
  jest.setSystemTime(PHONE_NOW);
  await renderRouter('./src/app', { initialUrl: '/recipes' });
  await screen.findByTestId('recipes-screen');
  await fireEvent.press(screen.getByRole('tab', { name: 'Semaine' }));
  await screen.findByTestId('meals-grid');
  await press('Faire les courses');
  await screen.findByTestId('shopping-screen');
  return requests;
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

function needRow(name: string | RegExp) {
  return screen.getByRole('checkbox', { name });
}

function checkedOf(name: string | RegExp): boolean | undefined {
  return (needRow(name).props['accessibilityState'] as { checked?: boolean }).checked;
}

function flatText(element: { props: { style?: unknown } }): TextStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<TextStyle>) ?? {};
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  // The clock of the phone is set before the first render: renderRouter's own keeps its time.
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  useConversationStore.setState({ connectivity: 'online' });
  useNoticeStore.setState({ notice: null });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Faire les courses (#601)', () => {
  it('l’onglet Semaine ouvre l’écran pour la semaine affichée, à partir d’aujourd’hui', async () => {
    const requests = await openFromWeek();

    expect(shoppingReads(requests)).toEqual(['/meals/shopping?start=2026-12-28&from=2026-12-29']);
    expect(
      await screen.findByText('5 repas, du mardi 29 au dimanche 3 · décoche ce que tu as déjà'),
    ).toBeOnTheScreen();
  });

  it('la semaine suivante est lue dès son lundi', async () => {
    const requests = serveAll();
    jest.setSystemTime(PHONE_NOW);
    await renderRouter('./src/app', { initialUrl: '/recipes' });
    await screen.findByTestId('recipes-screen');
    await fireEvent.press(screen.getByRole('tab', { name: 'Semaine' }));
    await screen.findByTestId('meals-week');
    await press('Semaine suivante');
    await press('Voir les cases');
    await press('Faire les courses');
    await screen.findByTestId('shopping-screen');

    expect(shoppingReads(requests)).toEqual(['/meals/shopping?start=2027-01-04&from=2026-12-29']);
    expect(await screen.findByText(/^5 repas, du lundi 4 au dimanche 10/u)).toBeOnTheScreen();
  });

  it('sans semaine dans l’adresse, prend la semaine d’aujourd’hui', async () => {
    const requests = await openShopping('/recipes/shopping?start=pas-un-jour');

    await screen.findByText(/^5 repas/u);
    expect(shoppingReads(requests)).toEqual(['/meals/shopping?start=2026-12-28&from=2026-12-29']);
  });

  it('range les besoins par rayon, dans l’ordre du magasin, ceux sans rayon en dernier', async () => {
    await openShopping('/recipes/shopping?start=2026-12-28');
    await screen.findByText(/^5 repas/u);

    const headers = screen.getAllByTestId('shopping-aisle').map((header) => {
      const text = within(header).getByRole('header');
      return text.props['children'] as string;
    });
    expect(headers).toEqual([
      'Fruits et légumes',
      'Boucherie',
      'Crèmerie',
      'Épicerie',
      'Sans rayon',
    ]);
    const butcher = screen.getAllByTestId('shopping-aisle')[1];
    expect(butcher).toBeDefined();
    if (butcher === undefined) return;
    expect(
      within(butcher)
        .getAllByRole('checkbox')
        .map((row) => row.props['accessibilityLabel'] as string),
    ).toEqual(['600 g blancs de poulet, Curry de poulet', '200 g lardons, Quiche lorraine']);
  });

  it('coche tout sauf les basiques, et dit d’où vient chaque besoin en gris', async () => {
    await openShopping('/recipes/shopping?start=2026-12-28');
    await screen.findByText(/^5 repas/u);

    expect(checkedOf(/^3 oignons/u)).toBe(true);
    expect(checkedOf(/^1 c\. à s\. curry en poudre/u)).toBe(false);
    expect(checkedOf(/^sel/u)).toBe(false);
    expect(within(needRow(/^3 oignons/u)).getByText('3')).toBeOnTheScreen();
    expect(flatText(within(needRow(/^3 oignons/u)).getByText('3')).fontFamily).toMatch(/Bold/u);
    expect(
      within(needRow(/^3 oignons/u)).getByText('Curry de poulet, Quiche lorraine'),
    ).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Ajouter 6 éléments aux courses' }),
    ).toBeOnTheScreen();
  });

  it('suit les coches dans le bouton, inerte à zéro', async () => {
    const requests = await openShopping('/recipes/shopping?start=2026-12-28');
    await screen.findByText(/^5 repas/u);

    await fireEvent.press(needRow(/^3 oignons/u));
    await fireEvent.press(needRow(/^sel/u));

    expect(checkedOf(/^3 oignons/u)).toBe(false);
    expect(checkedOf(/^sel/u)).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Ajouter 6 éléments aux courses' }),
    ).toBeOnTheScreen();

    for (const name of [/^sel/u, /^600 g/u, /^200 g/u, /^4 œufs/u, /^45 cl/u, /^1 bouquet/u]) {
      await fireEvent.press(needRow(name));
    }
    const button = screen.getByRole('button', { name: 'Ajouter 0 élément aux courses' });
    expect(button.props['accessibilityState']).toMatchObject({ disabled: true });
    await fireEvent.press(button);
    expect(shoppingWrites(requests)).toEqual([]);
  });

  it('envoie les besoins cochés, se ferme et dit ce qui a été ajouté, avec « Voir la liste »', async () => {
    const requests = await openFromWeek();
    await screen.findByText(/^5 repas/u);
    await fireEvent.press(needRow(/^4 œufs/u));
    await fireEvent.press(needRow(/^sel/u));

    await press('Ajouter 6 éléments aux courses');

    expect(shoppingWrites(requests)).toEqual([
      {
        items: [
          { quantity: 3, unit: null, name: 'oignons', aisle: 'produce' },
          { quantity: 600, unit: 'g', name: 'blancs de poulet', aisle: 'butcher' },
          { quantity: 200, unit: 'g', name: 'lardons', aisle: 'butcher' },
          { quantity: 45, unit: 'cl', name: 'crème fraîche', aisle: 'dairy' },
          { quantity: null, unit: null, name: 'sel', aisle: 'grocery' },
          { quantity: 1, unit: null, name: 'bouquet garni', aisle: null },
        ],
      },
    ]);
    expect(await screen.findByTestId('meals-grid')).toBeOnTheScreen();
    expect(screen.queryByTestId('shopping-screen')).toBeNull();
    expect(await screen.findByText('6 ajoutés, 1 mis à jour')).toBeOnTheScreen();

    await press('Voir la liste');

    expect(await screen.findByTestId('list-screen')).toBeOnTheScreen();
    expect(await screen.findByText('500 g farine')).toBeOnTheScreen();
    expect(screen.queryByText('6 ajoutés, 1 mis à jour')).toBeNull();
  });

  it('annonce le message et son bouton aux lecteurs d’écran', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await openFromWeek();
    await screen.findByText(/^5 repas/u);

    await press('Ajouter 6 éléments aux courses');

    await screen.findByText('6 ajoutés, 1 mis à jour');
    expect(announce).toHaveBeenCalledWith('6 ajoutés, 1 mis à jour. Voir la liste');
  });

  it.each([
    ['d’autres besoins remettent les coches à zéro', true],
    ['les mêmes besoins gardent les coches', false],
  ])('à la relecture au retour sur l’écran, %s', async (_case, changes) => {
    let needs = NEEDS;
    await openFromWeek({ needs: () => needs });
    await screen.findByText(/^5 repas/u);
    await fireEvent.press(needRow(/^3 oignons/u));
    await fireEvent.press(needRow(/^sel/u));
    // Le poulet laisse sa place aux poireaux : les oignons et le sel gardent la leur.
    if (changes) {
      needs = [need(2, null, 'poireaux', 'produce', ['Quiche lorraine']), ...NEEDS.slice(1)];
    }

    await act(() => {
      router.push(`/lists/${COURSES.id}`);
    });
    await screen.findByTestId('list-screen');
    await act(() => {
      router.back();
    });
    await screen.findByTestId('shopping-screen');
    if (changes) await screen.findByRole('checkbox', { name: /^2 poireaux/u });

    expect(checkedOf(/^3 oignons/u)).toBe(changes);
    expect(checkedOf(/^sel/u)).toBe(!changes);
  });

  it('le message s’efface de lui-même, ou par sa croix', async () => {
    await openFromWeek();
    await screen.findByText(/^5 repas/u);
    await press('Ajouter 6 éléments aux courses');
    expect(await screen.findByText('6 ajoutés, 1 mis à jour')).toBeOnTheScreen();

    await press('Fermer le message');
    expect(screen.queryByText('6 ajoutés, 1 mis à jour')).toBeNull();

    useNoticeStore.getState().show({ text: 'Encore', action: null });
    expect(await screen.findByText('Encore')).toBeOnTheScreen();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(NOTICE_MS);
    });
    expect(screen.queryByText('Encore')).toBeNull();
  });

  it('deux appuis rapides sur le bouton n’envoient qu’un ajout', async () => {
    const requests = await openShopping('/recipes/shopping?start=2026-12-28', {
      shopping: (request) => (request.method === 'POST' ? hang(request) : undefined),
    });
    await screen.findByText(/^5 repas/u);
    const button = screen.getByRole('button', { name: 'Ajouter 6 éléments aux courses' });

    // Les deux appuis dans la même image, avant le rendu qui rend le bouton inerte.
    await act(async () => {
      void fireEvent.press(button);
      void fireEvent.press(button);
      await Promise.resolve();
    });

    expect(shoppingWrites(requests)).toHaveLength(1);
  });

  it('un envoi refusé laisse l’écran ouvert avec le message du serveur', async () => {
    let fail = true;
    const requests = await openShopping('/recipes/shopping?start=2026-12-28', {
      shopping: (request) =>
        fail && request.method === 'POST'
          ? json({ error: { code: 'conflict', message: 'La liste est pleine.' } }, 409)
          : undefined,
    });
    await screen.findByText(/^5 repas/u);

    await press('Ajouter 6 éléments aux courses');

    expect(await screen.findByText('La liste est pleine.')).toBeOnTheScreen();
    expect(screen.getByTestId('shopping-screen')).toBeOnTheScreen();

    fail = false;
    await press('Ajouter 6 éléments aux courses');
    await waitFor(() => {
      expect(shoppingWrites(requests)).toHaveLength(2);
    });
  });

  it('dit l’échec de la lecture, et réessaie', async () => {
    let fail = true;
    await openShopping('/recipes/shopping?start=2026-12-28', {
      shopping: () =>
        fail
          ? json({ error: { code: 'internal', message: 'Le serveur a un souci.' } }, 500)
          : undefined,
    });

    expect(await screen.findByText('Le serveur a un souci.')).toBeOnTheScreen();

    fail = false;
    await press('Réessayer');

    expect(await screen.findByText(/^5 repas/u)).toBeOnTheScreen();
  });

  it('sans recette à venir, dit qu’il n’y a rien à acheter', async () => {
    await openShopping('/recipes/shopping?start=2026-12-21', {
      shopping: (request) =>
        request.method === 'GET'
          ? json({ start: '2026-12-21', from: '2026-12-29', meals: 0, needs: [] })
          : undefined,
    });

    expect(
      await screen.findByText('Aucune recette à venir cette semaine : rien à acheter.'),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Ajouter/u })).toBeNull();
  });

  it('la croix ferme l’écran sans rien envoyer', async () => {
    const requests = await openFromWeek();
    await screen.findByText(/^5 repas/u);

    await press('Fermer');

    expect(await screen.findByTestId('meals-grid')).toBeOnTheScreen();
    expect(shoppingWrites(requests)).toEqual([]);
  });
});
