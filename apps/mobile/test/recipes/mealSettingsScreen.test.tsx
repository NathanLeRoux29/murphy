import { DEFAULT_MEAL_SETTINGS, type MealSettings } from '@murphy/shared';
import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { MIN_TOUCH } from '../../src/theme';
import { expoNotificationsMemory, resetExpoNotifications } from '../expoNotificationsStandIn';
import { json, serve, type Request } from '../fakeServer';
import { mealsHandler, mealsState, recipeSlot, type MealsState } from '../mealsFixtures';
import { mockGivenTime } from '../mockDateTimePicker';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { recipe } from '../recipesFixtures';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('@react-native-community/datetimepicker', () => {
  const { MockDateTimePicker } =
    jest.requireActual<typeof import('../mockDateTimePicker')>('../mockDateTimePicker');
  return { __esModule: true, default: MockDateTimePicker };
});

const fetchMock = jest.mocked(appFetch);

/** Tuesday 29 December 2026, 14:00 on the phone (Kiritimati, UTC+14). */
const PHONE_NOW = new Date('2026-12-29T00:00:00.000Z');
const TODAY = '2026-12-29';
const PREPARE = 'Préparer la semaine';
const COOKING = 'Avant de cuisiner';

/** The fake server of the meals, `onPut` answering the settings' `PUT` first when it gives one. */
function mealsServer(
  meals: MealsState,
  onPut?: (body: MealSettings) => Response | Promise<Response> | undefined,
): { puts: () => MealSettings[] } {
  const handler = mealsHandler(meals, TODAY, (request) =>
    request.method === 'PUT' && request.path === '/meals/settings'
      ? onPut?.(request.body as MealSettings)
      : undefined,
  );
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request: Request) => {
    if (request.path.startsWith('/meals')) return handler(request);
    if (request.path === '/conversations') return json({ conversations: [] });
    return json({});
  });
  return {
    puts: () =>
      requests
        .filter((request) => request.method === 'PUT' && request.path === '/meals/settings')
        .map((request) => request.body as MealSettings),
  };
}

async function openScreen(): Promise<void> {
  jest.setSystemTime(PHONE_NOW);
  await renderRouter('./src/app', { initialUrl: '/recipes/settings' });
  await screen.findByRole('switch', { name: PREPARE });
}

/** Lets the save and the alignment of the notifications run. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  });
}

/** The notifications of the Cuisine scheduled on the stand-in, by identifier. */
function scheduledMeals(): string[] {
  return [...expoNotificationsMemory.scheduled.values()]
    .filter((request) =>
      String((request.content as { data?: { murphy?: string } }).data?.murphy).startsWith('meals-'),
    )
    .map((request) => (request as { identifier?: string }).identifier ?? '')
    .sort();
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

function withSettings(change: Partial<MealSettings>): MealsState {
  return { ...mealsState(), settings: { ...DEFAULT_MEAL_SETTINGS, ...change } };
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  resetExpoNotifications();
  fetchMock.mockReset();
  mockGivenTime.current = new Date(2026, 11, 8, 6, 45, 0, 0);
  useSettingsStore.setState({ settings: undefined });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Réglages de la Cuisine (#602)', () => {
  it('la maquette : deux interrupteurs coupés au départ, leurs lignes grisées, et les parts', async () => {
    mealsServer(mealsState());
    await openScreen();

    expect(JSON.stringify(screen.toJSON())).toContain('"title":"Réglages de la Cuisine"');
    const prepare = screen.getByRole('switch', { name: PREPARE });
    expect(prepare).not.toBeChecked();
    expect(screen.getByText('si la semaine suivante est vide')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Jour, Dimanche' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Heure de la préparation, 10 h' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: COOKING })).not.toBeChecked();
    expect(screen.getByText('le repas du soir et « Cuisiner »')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Heure du repas du soir, 18 h 30' })).toBeDisabled();
    expect(flatStyle(screen.getByTestId('meal-settings-day')).opacity).toBe(0.4);
    expect(screen.getByText('pour un repas posé dans une case')).toBeOnTheScreen();
    expect(screen.getByTestId('meal-settings-servings')).toHaveTextContent('2');
    expect(flatStyle(prepare).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  });

  it('allumer « Préparer la semaine » l’enregistre et programme la notification, la semaine suivante étant vide', async () => {
    const server = mealsServer(mealsState());
    await openScreen();

    await fireEvent.press(screen.getByRole('switch', { name: PREPARE }));
    await settle();

    expect(server.puts()).toEqual([
      { ...DEFAULT_MEAL_SETTINGS, prepareWeek: { enabled: true, day: 7, time: '10:00' } },
    ]);
    expect(screen.getByRole('switch', { name: PREPARE })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Jour, Dimanche' })).toBeEnabled();
    expect(scheduledMeals()).toEqual(['meals-prepare']);
  });

  it('couper « Avant de cuisiner » annule ses notifications', async () => {
    const curry = recipe(1, { title: 'Curry de poulet' });
    const meals = withSettings({ beforeCooking: { enabled: true, time: '18:30' } });
    meals.slots.push(recipeSlot(1, '2026-12-30', 'dinner', curry));
    const server = mealsServer(meals);
    await openScreen();
    await settle();
    expect(scheduledMeals()).toEqual(['meals-tonight:2026-12-30']);

    await fireEvent.press(screen.getByRole('switch', { name: COOKING }));
    await settle();

    expect(server.puts()).toEqual([
      { ...DEFAULT_MEAL_SETTINGS, beforeCooking: { enabled: false, time: '18:30' } },
    ]);
    expect(scheduledMeals()).toEqual([]);
  });

  it('« Jour » ouvre le choix des sept jours ; le jour choisi est enregistré', async () => {
    const server = mealsServer(
      withSettings({ prepareWeek: { enabled: true, day: 7, time: '10:00' } }),
    );
    await openScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Jour, Dimanche' }));
    const sheet = screen.getByTestId('meal-settings-days');
    expect(
      within(sheet)
        .getAllByRole('radio')
        .map((day) => day.props['accessibilityLabel'] as string),
    ).toEqual(['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche']);
    expect(within(sheet).getByRole('radio', { name: 'Dimanche' })).toBeChecked();
    await fireEvent.press(within(sheet).getByRole('radio', { name: 'Mercredi' }));
    await settle();

    expect(screen.queryByTestId('meal-settings-days')).toBeNull();
    expect(server.puts()).toEqual([
      { ...DEFAULT_MEAL_SETTINGS, prepareWeek: { enabled: true, day: 3, time: '10:00' } },
    ]);
    expect(screen.getByRole('button', { name: 'Jour, Mercredi' })).toBeOnTheScreen();
  });

  it('les heures s’ouvrent sur le sélecteur du téléphone, et l’heure choisie est enregistrée', async () => {
    const server = mealsServer(
      withSettings({
        prepareWeek: { enabled: true, day: 7, time: '10:00' },
        beforeCooking: { enabled: true, time: '18:30' },
      }),
    );
    await openScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Heure du repas du soir, 18 h 30' }));
    await fireEvent.press(screen.getByTestId('meal-settings-picker-set'));
    await settle();

    expect(server.puts().at(-1)?.beforeCooking).toEqual({ enabled: true, time: '06:45' });
    expect(
      screen.getByRole('button', { name: 'Heure du repas du soir, 6 h 45' }),
    ).toBeOnTheScreen();

    mockGivenTime.current = new Date(2026, 11, 8, 9, 30, 0, 0);
    await fireEvent.press(screen.getByRole('button', { name: 'Heure de la préparation, 10 h' }));
    await fireEvent.press(screen.getByTestId('meal-settings-picker-set'));
    await settle();

    expect(server.puts().at(-1)?.prepareWeek).toEqual({ enabled: true, day: 7, time: '09:30' });
  });

  it('les parts par défaut se changent avec − et +, entre 1 et 50', async () => {
    const server = mealsServer(withSettings({ defaultServings: 1 }));
    await openScreen();

    expect(screen.getByRole('button', { name: 'Moins de parts' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Plus de parts' }));
    await settle();

    expect(server.puts()).toEqual([{ ...DEFAULT_MEAL_SETTINGS, defaultServings: 2 }]);
    expect(screen.getByTestId('meal-settings-servings')).toHaveTextContent('2');
    expect(screen.getByRole('button', { name: 'Moins de parts' })).toBeEnabled();
  });

  it('un refus du serveur remet le réglage et dit pourquoi', async () => {
    mealsServer(mealsState(), () =>
      json({ error: { code: 'invalid_request', message: 'Réglages invalides.' } }, 400),
    );
    await openScreen();

    await fireEvent.press(screen.getByRole('switch', { name: PREPARE }));
    await settle();

    expect(screen.getByRole('switch', { name: PREPARE })).not.toBeChecked();
    expect(screen.getByText('Réglage non enregistré. Réglages invalides.')).toBeOnTheScreen();
    expect(scheduledMeals()).toEqual([]);
  });
});
