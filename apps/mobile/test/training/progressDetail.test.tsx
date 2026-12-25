import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';

import type { TrainingProgressResponse } from '@murphy/shared';

import { fetch as appFetch } from '../../src/api/fetch';
import { colors } from '../../src/theme';
import { envelope, hang, json, serve } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';
import { drawing, squat, svgResponse } from '../exerciseFixtures';
import { PRESS_ID, progress, wednesdayGym } from '../trainingFixtures';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;
const PRESS_KEY = `exercise:${PRESS_ID}`;

/** What the fake server answers to `/training/progress`: the progress, nothing yet, or a cut. */
let answer: TrainingProgressResponse | 'hang' | 'offline' | 'error';

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  answer = progress;
  serve(fetchMock, BASE, (request) => {
    if (request.path === '/training/progress') {
      if (answer === 'hang') return hang(request);
      if (answer === 'offline') throw new Error('coupé');
      if (answer === 'error') return envelope(500, 'internal', 'Le serveur a eu un souci.');
      return json(answer);
    }
    // A session opened from a screen of progress: as the fixture holds it, under its id.
    const sessionId = /^\/training\/sessions\/([^/]+)$/.exec(request.path)?.[1];
    if (sessionId !== undefined) return json({ ...wednesdayGym, id: sessionId });
    const exercise = /^\/exercises\/([^/]+)$/.exec(request.path)?.[1];
    if (exercise !== undefined) return json(squat({ id: exercise }));
    if (/^\/exercises\/[^/]+\/images\/[01]$/.test(request.path)) return svgResponse(drawing(100));
    if (request.path === '/conversations') return json({ conversations: [] });
    if (request.path === '/lists') return json({ lists: [] });
    throw new Error(`Requête inattendue : ${request.path}`);
  });
});

async function openExercise(key: string): Promise<void> {
  await renderRouter('./src/app', { initialUrl: `/progress/${encodeURIComponent(key)}` });
  await screen.findByTestId('progress-exercise-screen');
}

async function openRun(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/progress/run' });
  await screen.findByTestId('progress-run-screen');
}

function textColor(element: { props: { style?: unknown } }): unknown {
  return StyleSheet.flatten(element.props.style as StyleProp<TextStyle>)?.color;
}

describe('écran d’un exercice', () => {
  it('montre la grande courbe, le record et le gain depuis la 1re séance', async () => {
    await openExercise(PRESS_KEY);

    expect(await screen.findByRole('header', { name: 'Presse à cuisses' })).toBeOnTheScreen();
    expect(screen.getByText('Charge max, séance par séance')).toBeOnTheScreen();
    expect(screen.getByLabelText('De 25 kg à 40 kg en 4 séances')).toBeOnTheScreen();
    expect(screen.getByText('9 déc.')).toBeOnTheScreen();
    expect(screen.getByText('23 déc.')).toBeOnTheScreen();
    expect(screen.getByText('40 kg')).toBeOnTheScreen();
    expect(screen.getByText('Record · 23 déc.')).toBeOnTheScreen();
    expect(textColor(screen.getByText('+15 kg'))).toBe(colors.success);
    expect(screen.getByText('Depuis la 1re séance')).toBeOnTheScreen();
  });

  it('liste les séances, la plus récente d’abord, et chacune ouvre sa séance', async () => {
    await openExercise(PRESS_KEY);

    const rows = await screen.findAllByTestId('progress-session-row');
    expect(rows.map((row) => row.props['accessibilityLabel'] as unknown)).toEqual([
      'mer. 23 déc., 3 × 10 à 40 kg',
      'ven. 18 déc., 3 × 10 à 35 kg',
      'mar. 15 déc., 10 à 30 kg · 10 à 30 kg · 8 à 30 kg',
      'mer. 9 déc., 3 × 10 à 25 kg',
    ]);
    const [latest] = progress.exercises[0]?.points.slice(-1) ?? [];
    await fireEvent.press(screen.getByRole('button', { name: 'mer. 23 déc., 3 × 10 à 40 kg' }));

    await waitFor(() => {
      expect(screen).toHavePathname(`/sessions/${String(latest?.sessionId)}`);
    });
  });

  it('« Fiche de l’exercice » ouvre la fiche d’un exercice du catalogue', async () => {
    await openExercise(PRESS_KEY);

    await fireEvent.press(await screen.findByRole('button', { name: 'Fiche de l’exercice' }));

    expect(await screen.findByTestId('exercise-content')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/exercises/${PRESS_ID}`);
  });

  it('au poids du corps : total de la dernière séance, et pas de fiche pour un exercice libre', async () => {
    await openExercise('name:pompes');

    expect(await screen.findByText('Répétitions max en une série')).toBeOnTheScreen();
    expect(screen.getByText('38 rép.')).toBeOnTheScreen();
    expect(screen.getByText('Total de la dernière séance')).toBeOnTheScreen();
    expect(textColor(screen.getByText('38 rép.'))).toBe(colors.textStrong);
    expect(screen.queryByRole('button', { name: 'Fiche de l’exercice' })).toBeNull();
  });

  it('dit qu’un exercice inconnu n’a pas de progrès', async () => {
    await openExercise('name:inconnu');

    expect(await screen.findByText('Cet exercice n’a pas encore de progrès.')).toBeOnTheScreen();
    // Pas de nom à montrer : l'en-tête dit « Progrès », pas « Exercice ».
    expect(screen.getByRole('header', { name: 'Progrès' })).toBeOnTheScreen();
  });

  it('dit « Progrès » en en-tête pendant le chargement', async () => {
    answer = 'hang';
    await openExercise(PRESS_KEY);

    expect(screen.getByRole('header', { name: 'Progrès' })).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Exercice' })).toBeNull();
  });

  it('une relecture qui échoue garde l’exercice, avec « Pas pu actualiser · Réessayer »', async () => {
    await openExercise(PRESS_KEY);
    await screen.findByRole('header', { name: 'Presse à cuisses' });

    // Une erreur du serveur : hors connexion, le bandeau suffit (#463).
    answer = 'error';
    await act(() => {
      router.push('/settings');
    });
    await act(() => {
      router.back();
    });

    const banner = await screen.findByRole('button', { name: 'Pas pu actualiser. Réessayer' });
    expect(screen.getByRole('header', { name: 'Presse à cuisses' })).toBeOnTheScreen();
    expect(screen.getByText('Record · 23 déc.')).toBeOnTheScreen();

    answer = progress;
    await fireEvent.press(banner);

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Pas pu actualiser. Réessayer' })).toBeNull();
    });
    expect(screen.getByText('Record · 23 déc.')).toBeOnTheScreen();
  });
});

describe('écran de la course', () => {
  it('montre l’allure d’abord, la meilleure allure et la plus longue sortie', async () => {
    await openRun();

    expect(await screen.findByRole('header', { name: 'Course' })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Allure' })).toBeSelected();
    expect(
      screen.getByText('Allure moyenne, sortie par sortie (plus bas = plus rapide)'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('De 6:55 à 6:31 par kilomètre en 3 sorties')).toBeOnTheScreen();
    expect(screen.getByText('6:31 /km')).toBeOnTheScreen();
    expect(screen.getByText('Meilleure allure · 22 déc.')).toBeOnTheScreen();
    expect(screen.getByText('8,2 km')).toBeOnTheScreen();
    expect(screen.getByText('Plus longue sortie')).toBeOnTheScreen();
  });

  it('bascule sur la distance', async () => {
    await openRun();

    await fireEvent.press(await screen.findByRole('tab', { name: 'Distance' }));

    expect(screen.getByRole('tab', { name: 'Distance' })).toBeSelected();
    expect(screen.getByText('Distance, sortie par sortie')).toBeOnTheScreen();
    expect(screen.getByLabelText('De 5 km à 6,1 km en 3 sorties')).toBeOnTheScreen();
  });

  it('liste toutes les sorties, la plus récente d’abord, et chacune ouvre sa séance', async () => {
    await openRun();

    const rows = await screen.findAllByTestId('progress-session-row');
    expect(rows.map((row) => row.props['accessibilityLabel'] as unknown)).toEqual([
      'Footing · mar. 22 déc., 6,1 km · 40 min · 6:31 /km',
      'Footing · lun. 21 déc., 30 min',
      'Sortie longue · dim. 20 déc., 8,2 km · 55 min · 6:43 /km · 120 m D+',
      'Footing · ven. 11 déc., 5 km · 35 min · 6:55 /km',
    ]);
    await fireEvent.press(screen.getByRole('button', { name: 'Footing · lun. 21 déc., 30 min' }));

    await waitFor(() => {
      expect(screen).toHavePathname(`/sessions/${String(progress.runs[2]?.sessionId)}`);
    });
  });

  it('sans aucune distance, le dit à la place de la courbe et des chiffres', async () => {
    const [, , withoutDistance] = progress.runs;
    if (withoutDistance === undefined) throw new Error('Sorties incomplètes');
    answer = { exercises: [], runs: [withoutDistance] };
    await openRun();

    expect(
      await screen.findByText('Aucune sortie notée avec sa distance pour l’instant.'),
    ).toBeOnTheScreen();
    expect(screen.queryByText('Plus longue sortie')).toBeNull();
    expect(screen.getAllByTestId('progress-session-row')).toHaveLength(1);
  });
});

describe('ouverture depuis l’écran Progrès', () => {
  it('une ligne d’exercice ouvre son écran, la ligne Course celui de la course', async () => {
    await renderRouter('./src/app', { initialUrl: '/progress' });
    await screen.findByTestId('progress-screen');

    const [press] = await screen.findAllByRole('button', { name: /^Presse à cuisses, / });
    if (press === undefined) throw new Error('Pas de ligne de la presse');
    await fireEvent.press(press);
    expect(await screen.findByTestId('progress-exercise-screen')).toBeOnTheScreen();
    expect(
      within(screen.getByTestId('progress-exercise-screen')).getByText(
        'Charge max, séance par séance',
      ),
    ).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Retour' }));
    await screen.findByTestId('progress-screen');
    await fireEvent.press(screen.getByRole('button', { name: /^Course, / }));
    expect(await screen.findByTestId('progress-run-screen')).toBeOnTheScreen();
    expect(screen).toHavePathname('/progress/run');
  });
});
