import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';

import type { TrainingProgressResponse } from '@murphy/shared';

import { fetch as appFetch } from '../../src/api/fetch';
import { useConversationStore } from '../../src/state/conversations';
import { useOfflineBandStore } from '../../src/state/offlineBand';
import { colors } from '../../src/theme';
import { envelope, json, serve } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';
import { progress } from '../trainingFixtures';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;

/** What the fake server answers to `/training/progress`; « offline » throws, « error » fails. */
let answer: TrainingProgressResponse | 'offline' | 'error';

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useConversationStore.setState({ connectivity: 'online' });
  useOfflineBandStore.setState({ screens: 0 });
  answer = progress;
  serve(fetchMock, BASE, (request) => {
    if (request.path === '/training/progress') {
      if (answer === 'offline') throw new Error('coupé');
      if (answer === 'error') return envelope(500, 'internal', 'Le serveur a eu un souci.');
      return json(answer);
    }
    if (request.path === '/conversations') return json({ conversations: [] });
    throw new Error(`Requête inattendue : ${request.path}`);
  });
});

async function open(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/progress' });
  await screen.findByTestId('progress-screen');
}

function textColor(element: { props: { style?: unknown } }): unknown {
  return StyleSheet.flatten(element.props.style as StyleProp<TextStyle>)?.color;
}

describe('écran Progrès', () => {
  it('s’intitule « Progrès » et liste tous les exercices faits, le plus récent en haut', async () => {
    await open();

    expect(screen.getByRole('header', { name: 'Progrès' })).toBeOnTheScreen();
    const rows = await screen.findAllByTestId('progress-row');
    expect(rows.map((row) => row.props['accessibilityLabel'] as unknown)).toEqual([
      'Presse à cuisses, charge max, 4 séances : 40 kg, en progrès de +5',
      'Pompes, répétitions max, 4 séances : 14 rép., en progrès de +2',
      'Course, allure moyenne, 4 sorties : 6:31 /km, en progrès de −12 s',
      'Squat à la barre guidée, charge max, 3 séances : 30 kg, comme la fois d’avant',
      'Gainage latéral (planche latérale), durée max, 2 séances : 45 s, en progrès de +10 s',
      'Développé couché à la barre guidée, charge max, 2 séances : 22,5 kg, en recul de −2,5',
      'Rowing barre buste penché, charge max, 1 séance : 30 kg, 1re fois',
    ]);
  });

  it('écrit la mesure et le nombre de séances, la dernière valeur et la tendance', async () => {
    await open();
    const rows = await screen.findAllByTestId('progress-row');
    const [press, , run, squat, plank, bench, row] = rows;
    if (row === undefined || press === undefined || run === undefined) throw new Error('lignes');

    expect(within(press).getByText('Charge max · 4 séances')).toBeOnTheScreen();
    expect(within(run).getByText('Allure moyenne · 4 sorties')).toBeOnTheScreen();
    expect(within(plank ?? press).getByText('45 s')).toBeOnTheScreen();
    expect(textColor(within(press).getByText('+5'))).toBe(colors.success);
    expect(textColor(within(run).getByText('−12 s'))).toBe(colors.success);
    expect(textColor(within(bench ?? press).getByText('−2,5'))).toBe(colors.danger);
    expect(textColor(within(squat ?? press).getByText('= 0'))).toBe(colors.textSecondary);
    expect(textColor(within(row).getByText('1re fois'))).toBe(colors.textSecondary);
  });

  it('montre une mini-courbe par ligne, sauf la course sans allure', async () => {
    const [, , withoutDistance] = progress.runs;
    if (withoutDistance === undefined) throw new Error('Sorties incomplètes');
    answer = { exercises: progress.exercises.slice(0, 1), runs: [withoutDistance] };
    await open();

    const [press, run, ...others] = await screen.findAllByTestId('progress-row');
    expect(press).toBeDefined();
    expect(others).toEqual([]);
    // Les mini-courbes sont cachées aux lecteurs d'écran : la ligne dit sa valeur et sa tendance.
    expect(
      screen.getAllByTestId('progress-sparkline', { includeHiddenElements: true }),
    ).toHaveLength(1);
    if (run === undefined) throw new Error('Pas de ligne Course');
    expect(within(run).getByText('Allure moyenne · 1 sortie')).toBeOnTheScreen();
  });

  it('sans progrès encore, dit qu’ils viendront', async () => {
    answer = { exercises: [], runs: [] };
    await open();

    expect(
      await screen.findByText('Tes progrès apparaîtront ici dès ta première série notée.'),
    ).toBeOnTheScreen();
  });

  it('dit l’échec de la lecture, et « Réessayer » la refait', async () => {
    answer = 'error';
    await open();

    expect(
      await screen.findByText('Impossible de lire tes progrès pour l’instant.'),
    ).toBeOnTheScreen();
    answer = progress;
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));

    expect(await screen.findAllByTestId('progress-row')).toHaveLength(7);
  });

  it('sans réseau, les progrès s’afficheront avec le réseau, sous le bandeau (#463)', async () => {
    answer = 'offline';
    await open();

    expect(await screen.findByText('Les progrès s’afficheront avec le réseau.')).toBeOnTheScreen();
    expect(screen.getByTestId('offline-band')).toHaveTextContent(/^Hors connexion$/);
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();

    answer = progress;
    await act(() => {
      useConversationStore.getState().reportSuccess();
    });

    expect(await screen.findAllByTestId('progress-row')).toHaveLength(7);
    expect(screen.queryByTestId('offline-band')).toBeNull();
  });

  it('« Retour » ramène à l’accueil quand rien n’est derrière', async () => {
    await open();

    await fireEvent.press(screen.getByRole('button', { name: 'Retour' }));

    expect(screen).toHavePathname('/');
  });
});
