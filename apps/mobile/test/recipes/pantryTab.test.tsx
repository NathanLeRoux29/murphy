import * as SecureStore from 'expo-secure-store';
import { File } from 'expo-file-system';
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { pantryCopy, pantryCopyFile } from '../../src/pantry/copy';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors } from '../../src/theme';
import { json, serve, type Request } from '../fakeServer';
import { mockGivenDate } from '../mockDateTimePicker';
import { pantryHandler, pantryItem, pantryState, type PantryState } from '../pantryFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { recipesHandler, recipesState } from '../recipesFixtures';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Le sélecteur de date est un module natif : la doublure partagée répond ce que le téléphone
// donnerait.
jest.mock('@react-native-community/datetimepicker', () => {
  const { MockDateTimePicker } =
    jest.requireActual<typeof import('../mockDateTimePicker')>('../mockDateTimePicker');
  return { __esModule: true, default: MockDateTimePicker };
});

const fetchMock = jest.mocked(appFetch);

/** Wednesday 30 December 2026, 14:00 on the phone (Kiritimati, UTC+14). */
const PHONE_NOW = new Date('2026-12-30T00:00:00.000Z');

const YOGURTS = pantryItem(1, 'Yaourts nature', { quantity: 4, expiresOn: '2026-12-29' });
const ZUCCHINI = pantryItem(2, 'Courgettes', { quantity: 2, expiresOn: '2026-12-31' });
const CREAM = pantryItem(3, 'Crème fraîche', { quantity: 20, unit: 'cl', expiresOn: '2027-01-05' });
const EGGS = pantryItem(4, 'Œufs', { quantity: 6 });
const PARMESAN = pantryItem(5, 'Parmesan');
const CHICKEN = pantryItem(6, 'Blancs de poulet', { quantity: 600, unit: 'g', place: 'freezer' });
const RICE = pantryItem(7, 'Riz basmati', { quantity: 1, unit: 'kg', place: 'pantry' });

/** The stock of the mockup, in part. */
function mockupStock(): PantryState {
  return pantryState([PARMESAN, RICE, EGGS, CHICKEN, CREAM, ZUCCHINI, YOGURTS]);
}

/** Opens the Cuisine page on the tab Placard; the requests the fake server received come back. */
async function openPantry(
  stock: PantryState = mockupStock(),
  override?: (request: Request) => Response | Promise<Response> | undefined,
): Promise<Request[]> {
  const notebook = recipesHandler(recipesState([]));
  const pantry = pantryHandler(stock, override);
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.path.startsWith('/pantry')) return pantry(request);
    if (request.path.startsWith('/recipes')) return notebook(request);
    if (request.path === '/conversations') return json({ conversations: [] });
    return json({});
  });
  jest.setSystemTime(PHONE_NOW);
  await renderRouter('./src/app', { initialUrl: '/recipes' });
  await screen.findByTestId('recipes-screen');
  await fireEvent.press(screen.getByRole('tab', { name: 'Placard' }));
  await screen.findByTestId('pantry-tab');
  return requests;
}

function writes(requests: Request[]): { method: string; path: string; body: unknown }[] {
  return requests
    .filter((request) => request.method !== 'GET' && request.path.startsWith('/pantry'))
    .map(({ method, path, body }) => ({ method, path, body }));
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

/** Opens the sheet of a product from its row. */
async function openItem(label: string): Promise<void> {
  await press(await rowName(label));
  await screen.findByTestId('pantry-item-sheet');
}

async function rowName(label: string): Promise<string> {
  await screen.findByRole('button', { name: label });
  return label;
}

function sectionNames(): string[][] {
  return screen.getAllByTestId(/^pantry-section-/u).map((section) =>
    within(section)
      .getAllByTestId('pantry-row')
      .map((row) => String(row.props['accessibilityLabel'])),
  );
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
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  const file: File = pantryCopyFile();
  if (file.exists) file.delete();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('onglet Placard de la page Cuisine (#619)', () => {
  it('est le troisième onglet, et la page le retient', async () => {
    await openPantry();

    expect(
      screen.getAllByRole('tab').map((tab) => String(tab.props['accessibilityLabel'])),
    ).toEqual(['Carnet', 'Semaine', 'Placard']);
    expect(SecureStore.getItem('murphy.cuisineTab')).toBe('pantry');
  });

  it('ouverte avec `?tab=pantry`, la page montre l’onglet Placard', async () => {
    const pantry = pantryHandler(mockupStock());
    serve(fetchMock, TEST_SETTINGS.serverUrl, (request) =>
      request.path.startsWith('/pantry') ? pantry(request) : json({ recipes: [] }),
    );
    jest.setSystemTime(PHONE_NOW);
    await renderRouter('./src/app', { initialUrl: '/recipes?tab=pantry' });

    expect(await screen.findByTestId('pantry-tab')).toBeOnTheScreen();
    expect(SecureStore.getItem('murphy.cuisineTab')).toBe('pantry');
  });

  it('range les produits en Frigo, Congélateur et Placard, avec leur nombre, les dates d’abord', async () => {
    await openPantry();

    expect(await screen.findByText('Frigo')).toBeOnTheScreen();
    expect(within(screen.getByTestId('pantry-section-fridge')).getByText('5')).toBeOnTheScreen();
    expect(within(screen.getByTestId('pantry-section-freezer')).getByText('1')).toBeOnTheScreen();
    expect(sectionNames()).toEqual([
      [
        'Yaourts nature, 4, dépassé',
        'Courgettes, 2, demain',
        'Crème fraîche, 20 cl, dans 6 j',
        'Œufs, 6',
        'Parmesan',
      ],
      ['Blancs de poulet, 600 g'],
      ['Riz basmati, 1 kg'],
    ]);
  });

  it('met « dépassé » en rouge, « demain » en jaune, le reste en gris', async () => {
    await openPantry();

    expect(flatText(await screen.findByText('dépassé')).color).toBe(colors.dangerSoft);
    expect(flatText(screen.getByText('demain')).color).toBe(colors.warning);
    expect(flatText(screen.getByText('dans 6 j')).color).toBe(colors.textSecondary);
  });

  it('la loupe filtre par nom', async () => {
    await openPantry();
    await screen.findByText('Frigo');

    await press('Chercher un produit');
    await fireEvent.changeText(screen.getByLabelText('Nom du produit cherché'), 'oeuf');

    expect(sectionNames()).toEqual([['Œufs, 6']]);

    await fireEvent.changeText(screen.getByLabelText('Nom du produit cherché'), 'chocolat');

    expect(screen.getByText('Aucun produit ne correspond.')).toBeOnTheScreen();
  });

  it('vide, dit d’où viennent les produits et propose d’en ajouter un', async () => {
    await openPantry(pantryState());

    expect(await screen.findByText('Rien dans le placard')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Ajouter au placard' })).toBeNull();

    await press('Ajouter un produit');

    expect(await screen.findByTestId('pantry-add-sheet')).toBeOnTheScreen();
  });

  it('dit l’échec de la lecture, et réessaie', async () => {
    let fail = true;
    await openPantry(mockupStock(), (request) =>
      fail && request.method === 'GET'
        ? json({ error: { code: 'internal', message: 'Le serveur a un souci.' } }, 500)
        : undefined,
    );

    expect(await screen.findByText('Le serveur a un souci.')).toBeOnTheScreen();

    fail = false;
    await press('Réessayer');

    expect(await screen.findByText('Frigo')).toBeOnTheScreen();
  });
});

describe('ajouter au placard (#619)', () => {
  async function openAdd(stock?: PantryState): Promise<Request[]> {
    const requests = await openPantry(stock);
    await screen.findByText('Frigo');
    await press('Ajouter au placard');
    await screen.findByTestId('pantry-add-sheet');
    return requests;
  }

  function placeOn(): string[] {
    return ['Frigo', 'Congélateur', 'Placard'].filter(
      (name) =>
        (
          within(screen.getByTestId('pantry-add-sheet')).getByRole('button', { name }).props[
            'accessibilityState'
          ] as { selected?: boolean } | undefined
        )?.selected === true,
    );
  }

  it('devine l’endroit à la frappe, jusqu’à ce qu’on le choisisse', async () => {
    await openAdd();
    const name = screen.getByLabelText('Nom du produit');

    await fireEvent.changeText(name, 'Lait demi-écrémé');
    expect(placeOn()).toEqual(['Frigo']);

    await fireEvent.changeText(name, 'Petits pois surgelés');
    expect(placeOn()).toEqual(['Congélateur']);

    await fireEvent.changeText(name, 'Riz');
    expect(placeOn()).toEqual(['Placard']);

    await press('Frigo');
    await fireEvent.changeText(name, 'Riz cuit');
    expect(placeOn()).toEqual(['Frigo']);
  });

  it('envoie le nom, la quantité, l’unité, l’endroit et la date, puis montre le produit', async () => {
    const requests = await openAdd();

    await fireEvent.changeText(screen.getByLabelText('Nom du produit'), 'Lait demi-écrémé');
    await fireEvent.changeText(screen.getByLabelText('Quantité'), '2');
    await fireEvent.changeText(screen.getByLabelText('Unité'), 'l');
    await press('Demain');
    await press('Ajouter');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        {
          method: 'POST',
          path: '/pantry',
          body: {
            name: 'Lait demi-écrémé',
            quantity: 2,
            unit: 'l',
            place: 'fridge',
            expiresOn: '2026-12-31',
          },
        },
      ]);
    });
    expect(screen.queryByTestId('pantry-add-sheet')).toBeNull();
    expect(
      await screen.findByRole('button', { name: 'Lait demi-écrémé, 2 l, demain' }),
    ).toBeOnTheScreen();
  });

  it('seul le nom est obligatoire ; une date se choisit aussi au calendrier', async () => {
    mockGivenDate.current = new Date(2027, 0, 9, 12, 0);
    const requests = await openAdd();

    expect(
      screen.getByRole('button', { name: 'Ajouter' }).props['accessibilityState'],
    ).toMatchObject({ disabled: true });

    await fireEvent.changeText(screen.getByLabelText('Nom du produit'), 'Pâtes');
    await press('Choisir une date');
    await fireEvent.press(screen.getByTestId('pantry-date-picker-set'));
    await press('Ajouter');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        {
          method: 'POST',
          path: '/pantry',
          body: {
            name: 'Pâtes',
            quantity: null,
            unit: null,
            place: 'pantry',
            expiresOn: '2027-01-09',
          },
        },
      ]);
    });
  });

  it('une unité sans quantité, ou une quantité qui n’en est pas une, n’est pas envoyée', async () => {
    await openAdd();

    await fireEvent.changeText(screen.getByLabelText('Nom du produit'), 'Lait');
    await fireEvent.changeText(screen.getByLabelText('Unité'), 'l');

    expect(screen.getByText('Une unité va avec une quantité.')).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Ajouter' }).props['accessibilityState'],
    ).toMatchObject({ disabled: true });

    await fireEvent.changeText(screen.getByLabelText('Quantité'), 'deux');

    expect(screen.getByText('La quantité est un nombre, comme 2 ou 1,5.')).toBeOnTheScreen();
  });

  it('dit le refus du serveur et garde la feuille', async () => {
    await openAdd();

    await fireEvent.changeText(screen.getByLabelText('Nom du produit'), 'Sel');
    await press('Ajouter');

    expect(
      await screen.findByText('Les produits de base sont supposés toujours là.'),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('pantry-add-sheet')).toBeOnTheScreen();
  });
});

describe('feuille d’un produit (#619)', () => {
  it('change la quantité avec − et +, et l’enregistre tout de suite', async () => {
    const requests = await openPantry();
    await openItem('Courgettes, 2, demain');

    await press('Un de plus');

    await waitFor(() => {
      expect(screen.getByTestId('pantry-quantity')).toHaveTextContent('3');
    });
    await press('Un de moins');
    await waitFor(() => {
      expect(screen.getByTestId('pantry-quantity')).toHaveTextContent('2');
    });
    expect(writes(requests)).toEqual([
      { method: 'PATCH', path: `/pantry/${ZUCCHINI.id}`, body: { quantity: 3 } },
      { method: 'PATCH', path: `/pantry/${ZUCCHINI.id}`, body: { quantity: 2 } },
    ]);
  });

  it('un produit sans quantité en prend une avec +', async () => {
    const requests = await openPantry();
    await openItem('Parmesan');

    expect(screen.getByTestId('pantry-quantity')).toHaveTextContent('Aucune');
    expect(
      screen.getByRole('button', { name: 'Un de moins' }).props['accessibilityState'],
    ).toMatchObject({ disabled: true });

    await press('Un de plus');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'PATCH', path: `/pantry/${PARMESAN.id}`, body: { quantity: 1 } },
      ]);
    });
  });

  it('− à la dernière unité revient à « Fini »', async () => {
    const stock = pantryState([pantryItem(9, 'Citron', { quantity: 1 })]);
    const requests = await openPantry(stock);
    await openItem('Citron, 1');

    await press('Un de moins');

    await waitFor(() => {
      expect(screen.queryByTestId('pantry-item-sheet')).toBeNull();
    });
    expect(writes(requests)).toEqual([
      { method: 'POST', path: `/pantry/${pantryItem(9, '').id}/finish`, body: { restock: false } },
    ]);
    expect(await screen.findByText('Rien dans le placard')).toBeOnTheScreen();
  });

  it('change l’endroit et la date, enregistrés tout de suite', async () => {
    mockGivenDate.current = new Date(2027, 0, 2, 12, 0);
    const requests = await openPantry();
    await openItem('Courgettes, 2, demain');
    const sheet = () => within(screen.getByTestId('pantry-item-sheet'));

    expect(sheet().getByRole('button', { name: 'jeu. 31 déc.' })).toBeOnTheScreen();

    await fireEvent.press(sheet().getByRole('button', { name: 'Congélateur' }));
    await waitFor(() => {
      expect(
        sheet().getByRole('button', { name: 'Congélateur' }).props['accessibilityState'],
      ).toMatchObject({ selected: true });
    });
    await fireEvent.press(sheet().getByRole('button', { name: 'Aucune' }));
    await waitFor(() => {
      expect(sheet().queryByRole('button', { name: 'jeu. 31 déc.' })).toBeNull();
    });
    await fireEvent.press(sheet().getByRole('button', { name: 'Choisir une date' }));
    await fireEvent.press(screen.getByTestId('pantry-date-picker-set'));

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'PATCH', path: `/pantry/${ZUCCHINI.id}`, body: { place: 'freezer' } },
        { method: 'PATCH', path: `/pantry/${ZUCCHINI.id}`, body: { expiresOn: null } },
        { method: 'PATCH', path: `/pantry/${ZUCCHINI.id}`, body: { expiresOn: '2027-01-02' } },
      ]);
    });
    expect(await sheet().findByRole('button', { name: 'sam. 2 janv.' })).toBeOnTheScreen();
  });

  it('toucher la date du produit ouvre le calendrier sur elle', async () => {
    await openPantry();
    await openItem('Courgettes, 2, demain');

    await press('jeu. 31 déc.');

    expect(screen.getByTestId('pantry-date-picker')).toBeOnTheScreen();
  });

  it('corrige le nom d’un appui', async () => {
    const requests = await openPantry();
    await openItem('Courgettes, 2, demain');

    await press('Corriger le nom');
    await fireEvent.changeText(screen.getByLabelText('Nom du produit'), 'Courgettes vertes');
    await press('Garder');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'PATCH', path: `/pantry/${ZUCCHINI.id}`, body: { name: 'Courgettes vertes' } },
      ]);
    });
    expect(
      await within(screen.getByTestId('pantry-item-sheet')).findByRole('header', {
        name: 'Courgettes vertes',
      }),
    ).toBeOnTheScreen();
  });

  it.each([
    ['Fini', { method: 'POST', path: 'finish', body: { restock: false } }],
    ['Fini, à racheter', { method: 'POST', path: 'finish', body: { restock: true } }],
    ['Retirer du placard', { method: 'DELETE', path: '', body: undefined }],
  ])('« %s » retire le produit et ferme la feuille', async (button, sent) => {
    const stock = mockupStock();
    const requests = await openPantry(stock);
    await openItem('Courgettes, 2, demain');

    await press(button);

    await waitFor(() => {
      expect(screen.queryByTestId('pantry-item-sheet')).toBeNull();
    });
    expect(writes(requests)).toEqual([
      {
        method: sent.method,
        path: sent.path === '' ? `/pantry/${ZUCCHINI.id}` : `/pantry/${ZUCCHINI.id}/finish`,
        body: sent.body,
      },
    ]);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Courgettes, 2, demain' })).toBeNull();
    });
    expect(stock.restocked).toEqual(button === 'Fini, à racheter' ? ['Courgettes'] : []);
  });

  it('dit l’échec d’un changement dans la feuille', async () => {
    await openPantry(mockupStock(), (request) =>
      request.method === 'PATCH'
        ? json({ error: { code: 'not_found', message: 'Ce produit n’existe plus.' } }, 404)
        : undefined,
    );
    await openItem('Courgettes, 2, demain');

    await press('Un de plus');

    expect(await screen.findByText('Ce produit n’existe plus.')).toBeOnTheScreen();
  });
});

describe('placard sans réseau (#619)', () => {
  it('montre la copie gardée sur le téléphone, sans rien proposer de changer', async () => {
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    await pantryCopy.keep(pantryCopy.startRead(), [ZUCCHINI, EGGS]);
    await openPantry(pantryState(), () => {
      throw new TypeError('Network request failed');
    });

    expect(await screen.findByTestId('offline-band')).toBeOnTheScreen();
    expect(screen.getByTestId('offline-band').props['accessibilityLabel']).toMatch(
      /^Hors connexion, placard gardé /u,
    );
    expect(sectionNames()).toEqual([['Courgettes, 2, demain', 'Œufs, 6']]);
    expect(screen.queryByRole('button', { name: 'Ajouter au placard' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Courgettes, 2, demain' })).toBeNull();
  });

  it('garde le placard sur le téléphone à chaque lecture', async () => {
    await openPantry();

    await waitFor(async () => {
      expect((await pantryCopy.read())?.value).toHaveLength(7);
    });
  });
});
