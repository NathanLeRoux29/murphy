import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { MIN_TOUCH, spacing } from '../../src/theme';
import { expoNotificationsMemory, resetExpoNotifications } from '../expoNotificationsStandIn';
import { mockGivenTime } from '../mockDateTimePicker';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { scrollBottomPadding } from '../scrollContent';
import { resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Un téléphone en navigation par boutons, dessiné bord à bord : le bas du défilement en dépend.
const INSETS = { top: 24, bottom: 48, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));
jest.mock('@react-native-community/datetimepicker', () => {
  const { MockDateTimePicker } =
    jest.requireActual<typeof import('../mockDateTimePicker')>('../mockDateTimePicker');
  return { __esModule: true, default: MockDateTimePicker };
});

const fetchMock = jest.mocked(appFetch);
const SWITCH = 'Briefing chaque matin';
const EXPLANATION =
  'Chaque matin, Murphy te prépare ta journée : météo, agenda, séance, rappels et listes. Touche la notification pour l’ouvrir.';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Settings {
  enabled: boolean;
  time: string;
}

/**
 * Le serveur des réglages du briefing : `GET` rend ceux gardés, `PUT` les remplace et les renvoie,
 * sauf si `onPut` répond autre chose. Les autres routes (lues au démarrage) sont injoignables.
 */
function briefingServer(
  stored: Settings,
  onPut?: (body: Settings) => Promise<Response>,
): { puts: Settings[] } {
  let kept = stored;
  const puts: Settings[] = [];
  fetchMock.mockImplementation((input, init) => {
    if (new URL(input as string).pathname !== '/briefing/settings') {
      return Promise.reject(new TypeError('Network request failed'));
    }
    if ((init?.method ?? 'GET') === 'PUT') {
      const body = JSON.parse(init?.body as string) as Settings;
      puts.push(body);
      if (onPut) return onPut(body);
      kept = body;
      return Promise.resolve(json(kept));
    }
    return Promise.resolve(json(kept));
  });
  return { puts };
}

async function openScreen(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/briefing-settings' });
  await screen.findByRole('switch', { name: SWITCH });
}

function hourRow() {
  return screen.getByTestId('briefing-hour');
}

/** Les notifications du briefing programmées sur la doublure d'expo-notifications. */
function scheduledBriefings(): { trigger: unknown }[] {
  return [...expoNotificationsMemory.scheduled.values()].filter(
    (request) => (request.content as { data?: { murphy?: string } }).data?.murphy === 'briefing',
  );
}

/** Laisse les promesses de l'enregistrement et de l'alignement se dérouler. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

let listRead: jest.SpyInstance;

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  resetExpoNotifications();
  fetchMock.mockReset();
  mockGivenTime.current = new Date(2026, 11, 8, 6, 45, 0, 0);
  useSettingsStore.setState({ settings: undefined });
  listRead = jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  listRead.mockRestore();
});

describe('écran Briefing du matin (#385)', () => {
  it('laisse la place à la barre de navigation sous le défilement (#500)', async () => {
    briefingServer({ enabled: true, time: '07:30' });
    await openScreen();

    expect(scrollBottomPadding('briefing-settings-screen')).toBe(INSETS.bottom + spacing[4]);
  });

  it('montre l’interrupteur allumé, l’heure et le texte d’explication', async () => {
    briefingServer({ enabled: true, time: '07:30' });
    await openScreen();

    const toggle = screen.getByRole('switch', { name: SWITCH });
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Heure, 7 h 30' })).toBeEnabled();
    expect(screen.getByText('7 h 30')).toBeOnTheScreen();
    expect(screen.getByText(EXPLANATION)).toBeOnTheScreen();
    expect(flatStyle(toggle).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(flatStyle(hourRow()).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  });

  it('titre l’écran « Briefing du matin »', async () => {
    briefingServer({ enabled: true, time: '07:30' });
    await openScreen();

    // La pile native porte le titre dans la configuration de l'en-tête, pas dans un texte.
    expect(JSON.stringify(screen.toJSON())).toContain('"title":"Briefing du matin"');
  });

  it('coupé, la ligne « Heure » reste visible mais grisée et inactive', async () => {
    briefingServer({ enabled: false, time: '07:30' });
    await openScreen();

    expect(screen.getByRole('switch', { name: SWITCH })).not.toBeChecked();
    const row = screen.getByRole('button', { name: 'Heure, 7 h 30' });
    expect(row).toBeDisabled();
    expect(flatStyle(hourRow()).opacity).toBe(0.4);
    await fireEvent.press(row);
    expect(screen.queryByTestId('briefing-picker')).toBeNull();
  });

  it('couper l’interrupteur l’enregistre tout de suite et annule la notification', async () => {
    const { puts } = briefingServer({ enabled: true, time: '07:30' });
    await openScreen();
    await settle();
    expect(scheduledBriefings()).toHaveLength(1);

    await fireEvent.press(screen.getByRole('switch', { name: SWITCH }));
    await settle();

    expect(puts).toEqual([{ enabled: false, time: '07:30' }]);
    expect(screen.getByRole('switch', { name: SWITCH })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Heure, 7 h 30' })).toBeDisabled();
    expect(scheduledBriefings()).toEqual([]);
  });

  it('rallumer l’interrupteur programme de nouveau la notification', async () => {
    const { puts } = briefingServer({ enabled: false, time: '07:30' });
    await openScreen();

    await fireEvent.press(screen.getByRole('switch', { name: SWITCH }));
    await settle();

    expect(puts).toEqual([{ enabled: true, time: '07:30' }]);
    expect(scheduledBriefings()).toEqual([
      expect.objectContaining({
        trigger: expect.objectContaining({ hour: 7, minute: 30 }) as unknown,
      }),
    ]);
  });

  it('en cas d’échec, l’interrupteur revient à sa valeur et l’écran dit pourquoi', async () => {
    briefingServer({ enabled: true, time: '07:30' }, () =>
      Promise.reject(new TypeError('Network request failed')),
    );
    await openScreen();

    await fireEvent.press(screen.getByRole('switch', { name: SWITCH }));
    await settle();

    expect(screen.getByRole('switch', { name: SWITCH })).toBeChecked();
    expect(
      screen.getByText(
        'Réglage non enregistré. Murphy fait dodo : impossible de joindre le serveur.',
      ),
    ).toBeOnTheScreen();
  });

  it('la ligne « Heure » ouvre le sélecteur natif ; l’heure choisie est enregistrée et programmée', async () => {
    const { puts } = briefingServer({ enabled: true, time: '07:30' });
    await openScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Heure, 7 h 30' }));
    expect(screen.getByTestId('briefing-picker')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('briefing-picker-set'));
    await settle();

    expect(screen.queryByTestId('briefing-picker')).toBeNull();
    expect(puts).toEqual([{ enabled: true, time: '06:45' }]);
    expect(screen.getByRole('button', { name: 'Heure, 6 h 45' })).toBeOnTheScreen();
    expect(scheduledBriefings()).toEqual([
      expect.objectContaining({
        trigger: expect.objectContaining({ hour: 6, minute: 45 }) as unknown,
      }),
    ]);
  });

  it('l’heure refusée par le serveur revient à l’ancienne, avec le message du serveur', async () => {
    briefingServer({ enabled: true, time: '07:30' }, () =>
      Promise.resolve(
        json({ error: { code: 'invalid_request', message: 'Heure invalide.' } }, 400),
      ),
    );
    await openScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Heure, 7 h 30' }));
    await fireEvent.press(screen.getByTestId('briefing-picker-set'));
    await settle();

    expect(screen.getByRole('button', { name: 'Heure, 7 h 30' })).toBeOnTheScreen();
    expect(screen.getByText('Réglage non enregistré. Heure invalide.')).toBeOnTheScreen();
  });

  it('fermer le sélecteur sans choisir ne change rien', async () => {
    const { puts } = briefingServer({ enabled: true, time: '07:30' });
    await openScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Heure, 7 h 30' }));
    await fireEvent.press(screen.getByTestId('briefing-picker-dismiss'));

    expect(screen.queryByTestId('briefing-picker')).toBeNull();
    expect(puts).toEqual([]);
  });

  it('choisir la même heure n’envoie rien', async () => {
    const { puts } = briefingServer({ enabled: true, time: '06:45' });
    await openScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Heure, 6 h 45' }));
    await fireEvent.press(screen.getByTestId('briefing-picker-set'));
    await settle();

    expect(puts).toEqual([]);
  });

  it('dit pourquoi les réglages n’ont pas pu être lus', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Network request failed')));
    await renderRouter('./src/app', { initialUrl: '/briefing-settings' });

    expect(
      await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('switch', { name: SWITCH })).toBeNull();
  });
});
