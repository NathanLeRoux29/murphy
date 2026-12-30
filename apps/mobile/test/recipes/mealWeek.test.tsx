import * as SecureStore from 'expo-secure-store';
import { File } from 'expo-file-system';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { mealWeekCopy, mealWeekCopyFile } from '../../src/meals/weekCopy';
import * as remindersApp from '../../src/reminders/app';
import { useSettingsStore } from '../../src/settings/store';
import { useSharedFilesStore } from '../../src/share/store';
import { useConversationStore } from '../../src/state/conversations';
import { hang, json, serve, type Request } from '../fakeServer';
import {
  leftoversSlot,
  mealsHandler,
  mealsState,
  recipeSlot,
  textSlot,
  type MealsState,
} from '../mealsFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { recipe, recipesHandler, recipesState } from '../recipesFixtures';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);

/** Tuesday 29 December 2026, 14:00 on the phone (Kiritimati, UTC+14). */
const PHONE_NOW = new Date('2026-12-29T00:00:00.000Z');
const TODAY = '2026-12-29';

const CURRY = recipe(1, { title: 'Curry de poulet', rating: 5 });
const GRATIN = recipe(2, { title: 'Gratin dauphinois', again: true });
const SOUP = recipe(3, { title: 'Soupe de potiron' });
/** The notebook, the most recently cooked first: the soup is the one forgotten the longest. */
const NOTEBOOK = [CURRY, GRATIN, SOUP];

/** The week of the mockup, in part. */
function mockupSlots(): MealsState['slots'] {
  const gratin = recipeSlot(1, '2026-12-28', 'dinner', GRATIN, 2);
  const curry = recipeSlot(2, TODAY, 'dinner', CURRY, 2, 2);
  return [
    textSlot(3, '2026-12-28', 'lunch', 'Resto'),
    gratin,
    textSlot(4, TODAY, 'lunch', 'Cantine'),
    curry,
    leftoversSlot(5, '2026-12-30', 'lunch', curry, 2),
  ];
}

/** Opens the Cuisine page on the tab Semaine; the requests the fake server received come back. */
async function openWeek(
  meals: MealsState = mealsState(mockupSlots(), NOTEBOOK),
  override?: (request: Request) => Response | Promise<Response> | undefined,
): Promise<Request[]> {
  const notebook = recipesHandler(recipesState(NOTEBOOK));
  const week = mealsHandler(meals, TODAY, override);
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.path.startsWith('/meals')) return week(request);
    if (request.path.startsWith('/recipes')) return notebook(request);
    if (request.path === '/conversations') return json({ conversations: [] });
    return json({});
  });
  jest.setSystemTime(PHONE_NOW);
  await renderRouter('./src/app', { initialUrl: '/recipes' });
  await screen.findByTestId('recipes-screen');
  await fireEvent.press(screen.getByRole('tab', { name: 'Semaine' }));
  await screen.findByTestId('meals-week');
  return requests;
}

function weekReads(requests: Request[]): string[] {
  return requests
    .filter((request) => request.method === 'GET' && request.path.startsWith('/meals/week'))
    .map((request) => request.path);
}

function writes(requests: Request[]): { method: string; path: string; body: unknown }[] {
  return requests
    .filter((request) => request.method !== 'GET' && request.path.startsWith('/meals'))
    .map(({ method, path, body }) => ({ method, path, body }));
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function openSlot(name: string | RegExp): Promise<void> {
  await press(name);
  await screen.findByTestId('meal-slot-sheet');
}

function flatText(element: { props: { style?: unknown } }): TextStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<TextStyle>) ?? {};
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  useSharedFilesStore.setState({ pending: null });
  useConversationStore.setState({ connectivity: 'online' });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  const file: File = mealWeekCopyFile();
  if (file.exists) file.delete();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('onglets de la page Cuisine (#600)', () => {
  it('ouvre le Carnet d’abord, puis retient l’onglet choisi', async () => {
    await openWeek();

    expect(screen.getByRole('tab', { name: 'Semaine' }).props['accessibilityState']).toEqual({
      selected: true,
    });
    expect(screen.queryByTestId('recipes-add')).toBeNull();
    expect(SecureStore.getItem('murphy.cuisineTab')).toBe('week');

    await fireEvent.press(screen.getByRole('tab', { name: 'Carnet' }));

    expect(await screen.findByTestId('recipes-add')).toBeOnTheScreen();
    expect(SecureStore.getItem('murphy.cuisineTab')).toBe('notebook');
  });
});

describe('réglages et notifications de la Cuisine (#602)', () => {
  it('le bouton des réglages de l’onglet Semaine ouvre les Réglages de la Cuisine', async () => {
    await openWeek();

    await press('Réglages de la Cuisine');

    expect(await screen.findByTestId('meal-settings-screen')).toBeOnTheScreen();
  });

  it('le Carnet n’a pas le bouton des réglages', async () => {
    await openWeek();
    await fireEvent.press(screen.getByRole('tab', { name: 'Carnet' }));

    expect(screen.queryByRole('button', { name: 'Réglages de la Cuisine' })).toBeNull();
  });

  it('ouverte par « Voir la semaine » (`?tab=week`), la page montre l’onglet Semaine', async () => {
    const meals = mealsHandler(mealsState(mockupSlots(), NOTEBOOK), TODAY);
    serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
      if (request.path.startsWith('/meals')) return meals(request);
      if (request.path.startsWith('/recipes'))
        return recipesHandler(recipesState(NOTEBOOK))(request);
      return json({});
    });
    jest.setSystemTime(PHONE_NOW);
    await renderRouter('./src/app', { initialUrl: '/recipes?tab=week' });

    expect(await screen.findByTestId('meals-week')).toBeOnTheScreen();
    expect(SecureStore.getItem('murphy.cuisineTab')).toBe('week');
  });

  it('chaque lecture de la semaine réaligne les notifications, avec la semaine lue', async () => {
    const sync = jest.spyOn(remindersApp, 'syncMeals').mockResolvedValue();
    await openWeek();

    await waitFor(() => {
      expect(sync).toHaveBeenCalledWith({
        week: expect.objectContaining({ start: '2026-12-28' }) as unknown,
      });
    });
  });

  it('une semaine passée ne sert pas aux notifications : sa lecture ne les réaligne pas', async () => {
    const sync = jest.spyOn(remindersApp, 'syncMeals').mockResolvedValue();
    await openWeek();
    await press('Semaine précédente');
    await press('Semaine suivante');
    await press('Semaine suivante');

    const weeksGiven = sync.mock.calls.flatMap(([known]) =>
      known?.week === undefined ? [] : [known.week.start],
    );
    expect(weeksGiven).toEqual(['2026-12-28', '2026-12-28', '2027-01-04']);
  });
});

describe('onglet Semaine (#600)', () => {
  it('lit la semaine d’aujourd’hui et montre ses cases, midi et soir', async () => {
    const requests = await openWeek();

    expect(weekReads(requests)).toEqual([`/meals/week?start=2026-12-28`]);
    expect(screen.getByText('Cette semaine · 28 déc. – 3 janv.')).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Mardi 29, soir : Curry de poulet, 4 parts' }),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Mardi 29, midi : Cantine' })).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Mercredi 30, midi : Restes : Curry de poulet, 2 parts' }),
    ).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Dimanche 3, soir : rien de prévu' }),
    ).toBeOnTheScreen();
    expect(screen.getAllByTestId(/^meal-slot-/u)).toHaveLength(14);
  });

  it('met aujourd’hui en violet, estompe les jours passés, et met un texte en italique', async () => {
    await openWeek();

    expect(screen.getByTestId('meal-day-today')).toBeOnTheScreen();
    expect(within(screen.getByTestId('meal-day-today')).getByText('Mar.')).toBeOnTheScreen();
    expect(screen.getByTestId('meal-row-2026-12-28').props['style']).toEqual(
      expect.arrayContaining([expect.objectContaining({ opacity: expect.any(Number) as number })]),
    );
    expect(flatText(screen.getByText('Cantine')).fontStyle).toBe('italic');
    expect(
      screen.getAllByTestId('meal-leftovers-icon', { includeHiddenElements: true }),
    ).toHaveLength(1);
  });

  it('va à la semaine passée et à la suivante, pas au-delà', async () => {
    const requests = await openWeek();

    await press('Semaine précédente');
    expect(await screen.findByText('Semaine dernière · 21 – 27 déc.')).toBeOnTheScreen();

    await press('Semaine suivante');
    await press('Semaine suivante');
    expect(await screen.findByText('Semaine prochaine · 4 – 10 janv.')).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Semaine suivante' }).props['accessibilityState'],
    ).toMatchObject({
      disabled: true,
    });
    expect(weekReads(requests)).toEqual([
      '/meals/week?start=2026-12-28',
      '/meals/week?start=2026-12-21',
      '/meals/week?start=2026-12-28',
      '/meals/week?start=2027-01-04',
    ]);
  });

  it('une semaine vide propose Murphy ou les cases', async () => {
    await openWeek();
    await press('Semaine suivante');

    expect(await screen.findByText('Rien de prévu')).toBeOnTheScreen();
    expect(screen.queryByTestId('meal-slot-2027-01-04-lunch')).toBeNull();

    await press('Voir les cases');

    expect(screen.getByRole('button', { name: 'Lundi 4, midi : rien de prévu' })).toBeOnTheScreen();
  });

  it('« Proposer la semaine » ouvre une nouvelle discussion avec la demande prête, sans l’envoyer', async () => {
    const requests = await openWeek();
    await press('Semaine suivante');
    await screen.findByText('Rien de prévu');

    await press('Proposer la semaine');

    expect(await screen.findByTestId('home-screen')).toBeOnTheScreen();
    await waitFor(() => {
      expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue(
        'Prépare-moi la semaine du lundi 4 janvier.',
      );
    });
    expect(requests.some((request) => request.path.endsWith('/messages'))).toBe(false);
  });

  it('« Proposer » sous une semaine remplie fait de même', async () => {
    await openWeek();

    await press('Proposer');

    expect(await screen.findByTestId('home-screen')).toBeOnTheScreen();
    await waitFor(() => {
      expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue(
        'Prépare-moi la semaine du lundi 28 décembre.',
      );
    });
  });

  it('dit l’échec de la lecture, et réessaie', async () => {
    let fail = true;
    await openWeek(mealsState(mockupSlots(), NOTEBOOK), (request) =>
      fail && request.path.startsWith('/meals/week')
        ? json({ error: { code: 'internal', message: 'Le serveur a un souci.' } }, 500)
        : undefined,
    );

    expect(await screen.findByText('Le serveur a un souci.')).toBeOnTheScreen();

    fail = false;
    await press('Réessayer');

    expect(await screen.findByText('Cette semaine · 28 déc. – 3 janv.')).toBeOnTheScreen();
  });

  it('sans réseau, montre la copie de la semaine gardée sur le téléphone', async () => {
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    await mealWeekCopy.keepWeek(mealWeekCopy.startRead(), {
      start: '2026-12-28',
      slots: [textSlot(3, TODAY, 'lunch', 'Cantine')],
    });
    await openWeek(mealsState(), () => {
      throw new TypeError('Network request failed');
    });

    expect(await screen.findByTestId('offline-band')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Mardi 29, midi : Cantine' })).toBeOnTheScreen();
  });

  it('sans réseau, une autre semaine attend le réseau au lieu de charger sans fin', async () => {
    await openWeek(mealsState(mockupSlots(), NOTEBOOK), (request) => {
      if (request.path === '/meals/week?start=2026-12-21') {
        throw new TypeError('Network request failed');
      }
      return undefined;
    });

    await press('Semaine précédente');

    expect(await screen.findByText('Cette semaine s’affichera avec le réseau.')).toBeOnTheScreen();
    expect(screen.queryByText('Chargement…')).toBeNull();
  });

  it('garde la semaine en cours sur le téléphone à chaque lecture', async () => {
    await openWeek();

    await waitFor(async () => {
      expect((await mealWeekCopy.read())?.week.slots).toHaveLength(5);
    });
  });
});

describe('feuille d’une case vide (#600)', () => {
  it('suggère « à refaire » puis les recettes pas cuisinées depuis longtemps, et pose celle choisie', async () => {
    const meals = mealsState(mockupSlots(), NOTEBOOK);
    const requests = await openWeek(meals);

    await openSlot('Vendredi 1er, soir : rien de prévu');

    expect(screen.getByText('Vendredi 1er · soir')).toBeOnTheScreen();
    const rows = await screen.findAllByTestId('meal-recipe-choice');
    expect(rows.map((row) => row.props['accessibilityLabel'] as unknown)).toEqual([
      expect.stringMatching(/^Gratin dauphinois/u),
      expect.stringMatching(/^Soupe de potiron/u),
      expect.stringMatching(/^Curry de poulet/u),
    ]);

    await fireEvent.press(screen.getByRole('button', { name: /^Soupe de potiron/u }));

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        {
          method: 'PUT',
          path: '/meals/slots/2027-01-01/dinner',
          body: { recipeId: SOUP.id },
        },
      ]);
    });
    expect(await screen.findByTestId('meal-servings')).toHaveTextContent('2 parts');
    expect(
      screen.getByRole('button', { name: 'Vendredi 1er, soir : Soupe de potiron, 2 parts' }),
    ).toBeOnTheScreen();
  });

  it('cherche dans le carnet et filtre', async () => {
    const requests = await openWeek();
    await openSlot('Vendredi 1er, soir : rien de prévu');

    await fireEvent.changeText(screen.getByLabelText('Chercher dans le carnet'), 'potiron');
    await act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => {
      expect(screen.getAllByTestId('meal-recipe-choice')).toHaveLength(1);
    });
    expect(requests.some((request) => request.path === '/recipes?query=potiron')).toBe(true);
  });

  it('écrit un repas sans recette', async () => {
    const requests = await openWeek();
    await openSlot('Vendredi 1er, midi : rien de prévu');

    await press('Écrire un repas sans recette');
    await fireEvent.changeText(screen.getByLabelText('Le repas'), '  Pizza maison ');
    await press('Garder');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'PUT', path: '/meals/slots/2027-01-01/lunch', body: { text: 'Pizza maison' } },
      ]);
    });
    expect(
      await screen.findByRole('button', { name: 'Vendredi 1er, midi : Pizza maison' }),
    ).toBeOnTheScreen();
  });

  it('met les restes d’un repas d’avant, en disant les parts ajoutées', async () => {
    const requests = await openWeek();
    await openSlot('Jeudi 31, midi : rien de prévu');

    await press('Restes d’un autre repas');

    expect(
      await screen.findByRole('button', { name: 'Curry de poulet · mardi soir' }),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Cantine · mardi midi' })).toBeOnTheScreen();
    // Les restes eux-mêmes ne se proposent pas.
    expect(
      within(screen.getByTestId('meal-slot-sheet-sheet')).queryByRole('button', {
        name: /Restes : /u,
      }),
    ).toBeNull();

    await press('Curry de poulet · mardi soir');

    expect(
      screen.getByText(
        'Rien de plus dans les courses : Curry de poulet (mardi soir) passe de 4 à 6 parts.',
      ),
    ).toBeOnTheScreen();

    await press('Mettre les restes');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        {
          method: 'PUT',
          path: '/meals/slots/2026-12-31/lunch',
          body: { leftoversOf: mockupSlots()[3]?.id, servings: 2 },
        },
      ]);
    });
    expect(
      await screen.findByRole('button', { name: 'Mardi 29, soir : Curry de poulet, 6 parts' }),
    ).toBeOnTheScreen();
  });

  it('va chercher les restes dans la semaine d’avant pour le début de semaine', async () => {
    const meals = mealsState(
      [recipeSlot(9, '2026-12-27', 'dinner', GRATIN), ...mockupSlots()],
      NOTEBOOK,
    );
    const requests = await openWeek(meals);
    await openSlot('Mardi 29, midi : Cantine');
    await press('Changer');
    await press('Restes d’un autre repas');

    expect(
      await screen.findByRole('button', { name: 'Gratin dauphinois · dimanche soir' }),
    ).toBeOnTheScreen();
    expect(weekReads(requests)).toContain('/meals/week?start=2026-12-21');
  });
});

describe('feuille d’une case remplie (#600)', () => {
  it('montre la recette, ses parts et ses restes, et change les parts', async () => {
    const requests = await openWeek();
    await openSlot('Mardi 29, soir : Curry de poulet, 4 parts');

    expect(screen.getByText('Mardi 29 · soir')).toBeOnTheScreen();
    expect(screen.getByTestId('meal-servings')).toHaveTextContent('2 parts');
    expect(
      screen.getByText('2 parts serviront aux restes de mercredi midi : tu cuisines 4 parts.'),
    ).toBeOnTheScreen();

    await press('Une part de plus');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'PATCH', path: '/meals/slots/2026-12-29/dinner', body: { servings: 3 } },
      ]);
    });
    expect(await screen.findByTestId('meal-servings')).toHaveTextContent('3 parts');
  });

  it('« Cuisiner » ouvre le mode cuisine avec les parts, restes compris', async () => {
    await openWeek();
    await openSlot('Mardi 29, soir : Curry de poulet, 4 parts');

    await press('Cuisiner');

    expect(await screen.findByText('Curry de poulet · 4 parts')).toBeOnTheScreen();
  });

  it('« Ouvrir la recette » ouvre son écran', async () => {
    await openWeek();
    await openSlot('Mardi 29, soir : Curry de poulet, 4 parts');

    await press('Ouvrir la recette');

    expect(await screen.findByTestId('recipe-content')).toBeOnTheScreen();
  });

  it('change les parts des restes', async () => {
    const requests = await openWeek();
    await openSlot('Mercredi 30, midi : Restes : Curry de poulet, 2 parts');

    await press('Une part de moins');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'PATCH', path: '/meals/slots/2026-12-30/lunch', body: { servings: 1 } },
      ]);
    });
  });

  it('vide une case sans restes', async () => {
    const requests = await openWeek();
    await openSlot('Mardi 29, midi : Cantine');

    await press('Vider');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'DELETE', path: '/meals/slots/2026-12-29/lunch', body: undefined },
      ]);
    });
    expect(
      await screen.findByRole('button', { name: 'Mardi 29, midi : rien de prévu' }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('meal-slot-sheet')).toBeNull();
  });

  it('vider la dernière case de la semaine garde la grille', async () => {
    await openWeek(mealsState([textSlot(3, TODAY, 'lunch', 'Cantine')], NOTEBOOK));
    await openSlot('Mardi 29, midi : Cantine');

    await press('Vider');

    expect(
      await screen.findByRole('button', { name: 'Mardi 29, midi : rien de prévu' }),
    ).toBeOnTheScreen();
    expect(screen.queryByText('Rien de prévu')).toBeNull();
  });

  it('demande confirmation pour vider une case qui a des restes', async () => {
    const requests = await openWeek();
    await openSlot('Mardi 29, soir : Curry de poulet, 4 parts');

    await press('Vider');

    expect(screen.getByText('Ses restes de mercredi midi partiront aussi.')).toBeOnTheScreen();
    expect(writes(requests)).toEqual([]);

    await press('Vider avec les restes');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        {
          method: 'DELETE',
          path: '/meals/slots/2026-12-29/dinner?withLeftovers=true',
          body: undefined,
        },
      ]);
    });
    expect(
      await screen.findByRole('button', { name: 'Mercredi 30, midi : rien de prévu' }),
    ).toBeOnTheScreen();
  });

  it('« Changer » propose le carnet et remplace la case', async () => {
    const requests = await openWeek();
    await openSlot('Mardi 29, midi : Cantine');

    await press('Changer');
    const rows = await screen.findAllByTestId('meal-recipe-choice');
    const gratin = rows.find((row) =>
      String(row.props['accessibilityLabel']).startsWith('Gratin dauphinois'),
    );
    expect(gratin).toBeDefined();
    if (gratin === undefined) return;
    await fireEvent.press(gratin);

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'PUT', path: '/meals/slots/2026-12-29/lunch', body: { recipeId: GRATIN.id } },
      ]);
    });
  });

  it('dit le refus du serveur', async () => {
    await openWeek(mealsState(mockupSlots(), NOTEBOOK), (request) =>
      request.method === 'DELETE'
        ? json({ error: { code: 'not_found', message: 'Cette case est vide.' } }, 404)
        : undefined,
    );
    await openSlot('Mardi 29, midi : Cantine');

    await press('Vider');

    expect(await screen.findByText('Cette case est vide.')).toBeOnTheScreen();
  });
});

describe('relecture de la PR #604', () => {
  /** A pizza on Sunday evening whose leftovers are on Monday, in the next week. */
  function pizzaWeek(): MealsState {
    const pizza = textSlot(20, '2027-01-03', 'dinner', 'Pizza');
    return mealsState(
      [...mockupSlots(), pizza, leftoversSlot(21, '2027-01-04', 'lunch', pizza)],
      NOTEBOOK,
    );
  }

  it('vider une case dont les restes sont la semaine suivante : le refus du serveur mène à la confirmation', async () => {
    const requests = await openWeek(pizzaWeek());
    await openSlot('Dimanche 3, soir : Pizza');

    await press('Vider');

    expect(await screen.findByText('Ses restes partiront aussi.')).toBeOnTheScreen();
    expect(screen.queryByTestId('meal-slot-error')).toBeNull();

    await press('Vider avec les restes');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'DELETE', path: '/meals/slots/2027-01-03/dinner', body: undefined },
        {
          method: 'DELETE',
          path: '/meals/slots/2027-01-03/dinner?withLeftovers=true',
          body: undefined,
        },
      ]);
    });
    expect(
      await screen.findByRole('button', { name: 'Dimanche 3, soir : rien de prévu' }),
    ).toBeOnTheScreen();
  });

  it('changer une telle case : le refus mène à la confirmation, puis le même choix part avec ses restes', async () => {
    const requests = await openWeek(pizzaWeek());
    await openSlot('Dimanche 3, soir : Pizza');

    await press('Changer');
    const rows = await screen.findAllByTestId('meal-recipe-choice');
    const gratin = rows.find((row) =>
      String(row.props['accessibilityLabel']).startsWith('Gratin dauphinois'),
    );
    expect(gratin).toBeDefined();
    if (gratin === undefined) return;
    await fireEvent.press(gratin);

    expect(await screen.findByText('Ses restes partiront aussi.')).toBeOnTheScreen();

    await press('Changer avec les restes');

    await waitFor(() => {
      expect(writes(requests)).toEqual([
        { method: 'PUT', path: '/meals/slots/2027-01-03/dinner', body: { recipeId: GRATIN.id } },
        {
          method: 'PUT',
          path: '/meals/slots/2027-01-03/dinner?withLeftovers=true',
          body: { recipeId: GRATIN.id },
        },
      ]);
    });
    expect(await screen.findByTestId('meal-servings')).toHaveTextContent('2 parts');
  });

  it('un 409 sans le code des restes dit le refus, sans demander de confirmation (#611)', async () => {
    await openWeek(mealsState(mockupSlots(), NOTEBOOK), (request) =>
      request.method === 'DELETE'
        ? json({ error: { code: 'conflict', message: 'Refusé : confirme plus tard.' } }, 409)
        : undefined,
    );
    await openSlot('Mardi 29, midi : Cantine');

    await press('Vider');

    expect(await screen.findByText('Refusé : confirme plus tard.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Vider avec les restes' })).toBeNull();
  });

  it('des restes refusés avec le code des restes mènent à la confirmation, quel que soit le message (#611)', async () => {
    const pizza = textSlot(20, '2027-01-03', 'dinner', 'Pizza');
    const meals = mealsState(
      [
        ...mockupSlots(),
        textSlot(22, '2027-01-02', 'dinner', 'Raclette'),
        pizza,
        leftoversSlot(21, '2027-01-04', 'lunch', pizza),
      ],
      NOTEBOOK,
    );
    const requests = await openWeek(meals, (request) =>
      request.method === 'PUT' && !request.path.includes('withLeftovers')
        ? json(
            {
              error: {
                code: 'conflict',
                message: 'Ce repas a des restes prévus plus tard.',
                reason: 'has_leftovers',
              },
            },
            409,
          )
        : undefined,
    );
    await openSlot('Dimanche 3, soir : Pizza');
    await press('Changer');
    await press('Restes d’un autre repas');
    await press('Raclette · samedi soir');

    await press('Mettre les restes');

    expect(await screen.findByText('Ses restes partiront aussi.')).toBeOnTheScreen();
    expect(screen.queryByTestId('meal-slot-error')).toBeNull();

    await press('Changer avec les restes');

    await waitFor(() => {
      expect(writes(requests).map((write) => write.path)).toEqual([
        '/meals/slots/2027-01-03/dinner',
        '/meals/slots/2027-01-03/dinner?withLeftovers=true',
      ]);
    });
  });

  it('relit le jour au retour sur la page : après minuit, la nouvelle semaine', async () => {
    await openWeek();
    await openSlot('Mardi 29, soir : Curry de poulet, 4 parts');
    await press('Ouvrir la recette');
    await screen.findByTestId('recipe-content');

    // Le lundi suivant, l'appli restée ouverte.
    jest.setSystemTime(new Date('2027-01-04T00:00:00.000Z'));
    await press('Retour à la Cuisine');

    expect(await screen.findByText('Cette semaine · 4 – 10 janv.')).toBeOnTheScreen();
    // Cette semaine-là est encore vide.
    await press('Voir les cases');
    expect(within(screen.getByTestId('meal-day-today')).getByText('Lun.')).toBeOnTheScreen();
  });

  it('« Cuisiner » et « Ouvrir la recette » attendent la fin d’un changement de parts', async () => {
    await openWeek(mealsState(mockupSlots(), NOTEBOOK), (request) =>
      request.method === 'PATCH' ? hang(request) : undefined,
    );
    await openSlot('Mardi 29, soir : Curry de poulet, 4 parts');

    await press('Une part de plus');

    expect(
      screen.getByRole('button', { name: 'Cuisiner' }).props['accessibilityState'],
    ).toMatchObject({ disabled: true });
    expect(
      screen.getByRole('button', { name: 'Ouvrir la recette' }).props['accessibilityState'],
    ).toMatchObject({ disabled: true });
  });
});
