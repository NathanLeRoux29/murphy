import type { TrainingActiveProgramResponse, TrainingSessionDetail } from '@murphy/shared';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { drawing, squat, svgResponse } from '../exerciseFixtures';
import { CONVERSATION_ID, conversation, envelope, json, serve, type Request } from '../fakeServer';
import { mockGivenTime } from '../mockDateTimePicker';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';
import {
  SQUAT_ID,
  SQUAT_ROW_ID,
  SQUAT_TIP,
  WALL_SIT_ROW_ID,
  WALL_SIT_TIP,
  activeProgram,
  fridayIntervals,
  squatSetDone,
  wednesdayGym,
} from '../trainingFixtures';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default:
    jest.requireActual<typeof import('../mockDateTimePicker')>('../mockDateTimePicker')
      .MockDateTimePicker,
}));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;
const SESSION_PATH = `/training/sessions/${wednesdayGym.id}`;

/** What the fake server holds; each test changes what it needs. */
interface SessionServer {
  program: TrainingActiveProgramResponse;
  session: TrainingSessionDetail;
  /** The answer to a set sent; by default, the set as the server keeps it. */
  logSet?: (request: Request) => Response;
  /** The answer to a move, a postponement or a skip. */
  reschedule?: (request: Request) => Response;
}

function defaultServer(): SessionServer {
  return { program: activeProgram, session: wednesdayGym };
}

/** The set the server keeps for this body: its id from its number. */
function keptSet(request: Request): Response {
  const body = request.body as { setNumber: number; reps: number; loadKg: number };
  return json({ ...squatSetDone(body.setNumber, body.reps, body.loadKg), ...body });
}

function answer(state: SessionServer, request: Request): Response {
  const { method, path } = request;
  if (path === '/training/program') return json(state.program);
  if (path === '/training/profile') return json({ profile: null });
  if (path === SESSION_PATH && method === 'GET') return json(state.session);
  if (path === `${SESSION_PATH}/sets`) return (state.logSet ?? keptSet)(request);
  if (path === `${SESSION_PATH}/reschedule`) {
    return state.reschedule?.(request) ?? json(state.session);
  }
  const exercise = /^\/exercises\/([^/]+)$/.exec(path)?.[1];
  if (exercise !== undefined) return json(squat({ id: exercise }));
  if (/^\/exercises\/[^/]+\/images\/[01]$/.test(path)) return svgResponse(drawing(100));
  if (path === '/conversations') return json({ conversations: [] });
  if (path.endsWith('/messages')) return json({ messages: [] });
  if (path === '/lists') return json({ lists: [] });
  throw new Error(`Requête inattendue : ${method} ${path}`);
}

/** Wednesday 30 December 2026, 18:40 on the phone and on the server. */
const NOW = new Date('2026-12-30T17:40:00Z');

async function openSession(state: SessionServer = defaultServer()): Promise<Request[]> {
  const requests = serve(fetchMock, BASE, (request) => answer(state, request));
  jest.setSystemTime(NOW);
  await renderRouter('./src/app', { initialUrl: `/sessions/${state.session.id}` });
  await screen.findByTestId('session-content');
  return requests;
}

function posts(requests: readonly Request[], suffix: string): unknown[] {
  return requests
    .filter((request) => request.method === 'POST' && request.path === SESSION_PATH + suffix)
    .map((request) => request.body);
}

/** The row of a set of an exercise. */
function setRow(rowId: string, setNumber: number) {
  return screen.getByTestId(`session-set-${rowId}-${String(setNumber)}`);
}

function checkbox(rowId: string, setNumber: number) {
  return within(setRow(rowId, setNumber)).getByRole('checkbox');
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
  mockGivenTime.current = new Date(2026, 11, 30, 19, 15, 0, 0);
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('écran de séance', () => {
  it('montre le titre, le jour, les exercices et leurs séries pré-remplies', async () => {
    await openSession();

    expect(screen.getByRole('header', { name: 'Salle · bas du corps et genou' })).toBeOnTheScreen();
    expect(screen.getByText('Mer. 30 déc. · 18 h 30 · 2 exercices · 50 min')).toBeOnTheScreen();
    expect(screen.getByText('3 × 10 · repos 1 min 30')).toBeOnTheScreen();
    expect(screen.getByText('4 × 30 s · repos 1 min')).toBeOnTheScreen();

    const first = setRow(SQUAT_ROW_ID, 1);
    expect(within(first).getByLabelText('Charge de la série 1, en kg')).toHaveDisplayValue('16');
    expect(within(first).getByLabelText('Répétitions de la série 1')).toHaveDisplayValue('10');
    expect(checkbox(SQUAT_ROW_ID, 1)).not.toBeChecked();
    expect(screen.getAllByTestId(/^session-set-/)).toHaveLength(7);
    const wallSit = setRow(WALL_SIT_ROW_ID, 4);
    expect(within(wallSit).getByLabelText('Durée de la série 4, en secondes')).toHaveDisplayValue(
      '30',
    );
    expect(within(wallSit).getByLabelText('Charge de la série 4, en kg')).toHaveDisplayValue('');
  });

  it('cocher une série l’envoie au serveur et lance le temps de repos', async () => {
    const requests = await openSession();

    await fireEvent.press(checkbox(SQUAT_ROW_ID, 1));

    expect(checkbox(SQUAT_ROW_ID, 1)).toBeChecked();
    await waitFor(() => {
      expect(posts(requests, '/sets')).toEqual([
        {
          sessionExerciseId: SQUAT_ROW_ID,
          setNumber: 1,
          reps: 10,
          loadKg: 16,
          durationSeconds: null,
        },
      ]);
    });
    const rest = screen.getByTestId('session-rest');
    expect(within(rest).getByText('Repos')).toBeOnTheScreen();
    expect(within(rest).getByText('1:30')).toBeOnTheScreen();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(18_000);
    });
    expect(within(screen.getByTestId('session-rest')).getByText('1:12')).toBeOnTheScreen();

    await press('Passer le repos');
    expect(screen.queryByTestId('session-rest')).toBeNull();
  });

  it('le repos s’efface tout seul une fois fini', async () => {
    await openSession();
    await fireEvent.press(checkbox(WALL_SIT_ROW_ID, 1));
    expect(within(screen.getByTestId('session-rest')).getByText('1:00')).toBeOnTheScreen();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(61_000);
    });
    expect(screen.queryByTestId('session-rest')).toBeNull();
  });

  it('envoie les répétitions et la charge corrigées', async () => {
    const requests = await openSession();
    const row = setRow(SQUAT_ROW_ID, 2);

    await fireEvent.changeText(within(row).getByLabelText('Répétitions de la série 2'), '8');
    await fireEvent(within(row).getByLabelText('Répétitions de la série 2'), 'endEditing');
    await fireEvent.changeText(within(row).getByLabelText('Charge de la série 2, en kg'), '17,5');
    await fireEvent(within(row).getByLabelText('Charge de la série 2, en kg'), 'endEditing');
    await fireEvent.press(checkbox(SQUAT_ROW_ID, 2));

    await waitFor(() => {
      expect(posts(requests, '/sets')).toEqual([
        {
          sessionExerciseId: SQUAT_ROW_ID,
          setNumber: 2,
          reps: 8,
          loadKg: 17.5,
          durationSeconds: null,
        },
      ]);
    });
    expect(within(row).getByLabelText('Charge de la série 2, en kg')).toHaveDisplayValue('17,5');
  });

  it('une valeur illisible revient à la précédente', async () => {
    await openSession();
    const field = within(setRow(SQUAT_ROW_ID, 1)).getByLabelText('Répétitions de la série 1');

    await fireEvent.changeText(field, 'beaucoup');
    await fireEvent(field, 'endEditing');

    expect(field).toHaveDisplayValue('10');
  });

  it('une série faite corrigée part de nouveau au serveur', async () => {
    const requests = await openSession({
      ...defaultServer(),
      session: { ...wednesdayGym, setLogs: [squatSetDone(1, 10, 16)] },
    });
    const field = within(setRow(SQUAT_ROW_ID, 1)).getByLabelText('Répétitions de la série 1');

    await fireEvent.changeText(field, '9');
    await fireEvent(field, 'endEditing');

    await waitFor(() => {
      expect(posts(requests, '/sets')).toEqual([
        {
          sessionExerciseId: SQUAT_ROW_ID,
          setNumber: 1,
          reps: 9,
          loadKg: 16,
          durationSeconds: null,
        },
      ]);
    });
    // Corriger une série déjà faite ne relance pas le repos.
    expect(screen.queryByTestId('session-rest')).toBeNull();
  });

  it('reprend les séries déjà notées après une fermeture de l’appli', async () => {
    await openSession({
      ...defaultServer(),
      session: { ...wednesdayGym, setLogs: [squatSetDone(1, 8, 14), squatSetDone(2, 10, 16)] },
    });

    expect(checkbox(SQUAT_ROW_ID, 1)).toBeChecked();
    expect(checkbox(SQUAT_ROW_ID, 2)).toBeChecked();
    expect(checkbox(SQUAT_ROW_ID, 3)).not.toBeChecked();
    const first = setRow(SQUAT_ROW_ID, 1);
    expect(within(first).getByLabelText('Répétitions de la série 1')).toHaveDisplayValue('8');
    expect(within(first).getByLabelText('Charge de la série 1, en kg')).toHaveDisplayValue('14');
  });

  it('une série refusée se décoche et l’échec est dit', async () => {
    await openSession({
      ...defaultServer(),
      logSet: () => envelope(409, 'conflict', 'Cette séance a été sautée.'),
    });

    await fireEvent.press(checkbox(SQUAT_ROW_ID, 1));

    expect(await screen.findByText('Cette séance a été sautée.')).toBeOnTheScreen();
    expect(checkbox(SQUAT_ROW_ID, 1)).not.toBeChecked();
  });

  it('sans réseau, la série se décoche et le dit', async () => {
    await openSession({
      ...defaultServer(),
      logSet: () => {
        throw new Error('coupé');
      },
    });

    await fireEvent.press(checkbox(SQUAT_ROW_ID, 1));

    expect(await screen.findByTestId('session-set-failed')).toBeOnTheScreen();
    expect(checkbox(SQUAT_ROW_ID, 1)).not.toBeChecked();
  });

  it('une séance sautée ne se coche pas', async () => {
    await openSession({ ...defaultServer(), session: { ...wednesdayGym, status: 'skipped' } });

    expect(screen.getByText('Séance sautée.')).toBeOnTheScreen();
    expect(checkbox(SQUAT_ROW_ID, 1)).toBeDisabled();
  });

  it('un exercice du catalogue ouvre sa fiche, avec le conseil lu dans la séance', async () => {
    const requests = await openSession();

    await press('Squat avec haltères, ouvrir la fiche');

    await screen.findByTestId('exercise-content');
    expect(screen).toHavePathname(`/exercises/${SQUAT_ID}`);
    expect(await screen.findByTestId('exercise-pain-tip')).toHaveTextContent(SQUAT_TIP);
    // Le conseil vient du serveur : la séance est relue, l'adresse ne le porte pas.
    expect(requests.filter((request) => request.path === SESSION_PATH).length).toBeGreaterThan(1);
  });

  it('un exercice libre n’a pas de fiche : son conseil est sous lui', async () => {
    await openSession();

    expect(screen.queryByRole('button', { name: /Chaise contre le mur/ })).toBeNull();
    expect(screen.getByText(WALL_SIT_TIP)).toBeOnTheScreen();
  });

  it('« Terminer la séance » ramène à la page Entraînement', async () => {
    serve(fetchMock, BASE, (request) => answer(defaultServer(), request));
    jest.setSystemTime(NOW);
    await renderRouter('./src/app', { initialUrl: '/training' });
    await screen.findByTestId('training-content');
    await press(/^mercredi 30, Salle/);
    await screen.findByTestId('session-content');

    await press('Terminer la séance');

    expect(await screen.findByTestId('training-content')).toBeOnTheScreen();
  });
});

describe('menu ⋮ de la séance', () => {
  async function openMenu(state: SessionServer = defaultServer()): Promise<Request[]> {
    const requests = await openSession(state);
    await press('Menu de la séance');
    await screen.findByTestId('session-menu');
    return requests;
  }

  it('propose déplacer, reporter, sauter et remplacer', async () => {
    await openMenu();

    expect(screen.getByText('Déplacer à un autre jour')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Reporter à la semaine prochaine' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Sauter cette séance' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remplacer un exercice' })).toBeEnabled();
  });

  it('grise les jours passés et ceux déjà pris', async () => {
    await openMenu();

    expect(screen.getByRole('button', { name: 'lundi 28, passé' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'mercredi 30, jour de la séance' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'vendredi 1, déjà une séance' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'jeudi 31' })).toBeEnabled();
  });

  it('déplace à un autre jour en renvoyant l’heure de la séance', async () => {
    const moved = { ...wednesdayGym, day: '2026-12-31', originalDay: '2026-12-30' };
    const requests = await openMenu({ ...defaultServer(), reschedule: () => json(moved) });

    expect(screen.getByRole('button', { name: /^Déplacer à/ })).toBeDisabled();
    await press('jeudi 31');
    await press('Déplacer à jeudi 31 décembre, 18 h 30');

    await waitFor(() => {
      expect(posts(requests, '/reschedule')).toEqual([
        { action: 'move', day: '2026-12-31', time: '18:30' },
      ]);
    });
    expect(await screen.findByText('Séance déplacée au jeudi 31 décembre.')).toBeOnTheScreen();
    expect(screen.queryByTestId('session-menu')).toBeNull();
    expect(screen.getByText('Jeu. 31 déc. · 18 h 30 · 2 exercices · 50 min')).toBeOnTheScreen();
  });

  it('change l’heure avec le sélecteur du téléphone', async () => {
    const requests = await openMenu();

    await press('Heure, 18 h 30');
    await fireEvent.press(screen.getByTestId('session-time-picker-set'));
    await press('jeudi 31');
    await press('Déplacer à jeudi 31 décembre, 19 h 15');

    await waitFor(() => {
      expect(posts(requests, '/reschedule')).toEqual([
        { action: 'move', day: '2026-12-31', time: '19:15' },
      ]);
    });
  });

  it('une séance sans heure se déplace sans heure', async () => {
    const noTime = { ...wednesdayGym, time: null };
    const requests = await openMenu({ ...defaultServer(), session: noTime });

    expect(screen.getByRole('button', { name: 'Heure, aucune' })).toBeOnTheScreen();
    await press('jeudi 31');
    await press('Déplacer à jeudi 31 décembre');

    await waitFor(() => {
      expect(posts(requests, '/reschedule')).toEqual([
        { action: 'move', day: '2026-12-31', time: null },
      ]);
    });
  });

  it('reporte à la semaine suivante, une seule fois', async () => {
    const later = { ...wednesdayGym, weekNumber: 4, day: '2027-01-06', originalDay: '2026-12-30' };
    const requests = await openMenu({ ...defaultServer(), reschedule: () => json(later) });

    await press('Reporter à la semaine prochaine');

    expect(await screen.findByText('Séance reportée au mercredi 6 janvier.')).toBeOnTheScreen();
    expect(posts(requests, '/reschedule')).toEqual([{ action: 'postpone' }]);
  });

  it('saute la séance', async () => {
    const requests = await openMenu({
      ...defaultServer(),
      reschedule: () => json({ ...wednesdayGym, status: 'skipped' }),
    });

    await press('Sauter cette séance');

    expect(await screen.findByText('Séance sautée.')).toBeOnTheScreen();
    expect(posts(requests, '/reschedule')).toEqual([{ action: 'skip' }]);
    expect(checkbox(SQUAT_ROW_ID, 1)).toBeDisabled();
  });

  it('dit le refus du serveur dans le panneau, qui reste ouvert', async () => {
    await openMenu({
      ...defaultServer(),
      reschedule: () =>
        envelope(409, 'conflict', 'C’est la dernière semaine du programme : rien après.'),
    });

    await press('Reporter à la semaine prochaine');

    expect(
      await screen.findByText('C’est la dernière semaine du programme : rien après.'),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('session-menu')).toBeOnTheScreen();
  });

  it('« Remplacer un exercice » demande une variante à Murphy', async () => {
    jest
      .spyOn(useConversationStore.getState(), 'create')
      .mockClear()
      .mockResolvedValue({ ok: true, value: conversation(CONVERSATION_ID, null) });
    const sendFirst = jest
      .spyOn(useMessageStore.getState(), 'sendFirst')
      .mockClear()
      .mockReturnValue(true);
    await openMenu();

    await press('Remplacer un exercice');
    await press('Remplacer « Squat avec haltères »');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(sendFirst).toHaveBeenCalledWith(
      CONVERSATION_ID,
      'Dans ma séance « Salle · bas du corps et genou » du mercredi 30 décembre, propose-moi une variante pour « Squat avec haltères ».',
    );
  });

  it('une séance faite n’a pas de menu', async () => {
    await openSession({ ...defaultServer(), session: { ...wednesdayGym, status: 'done' } });

    expect(screen.queryByRole('button', { name: 'Menu de la séance' })).toBeNull();
  });

  it('une course montre son menu, sans séries', async () => {
    await openSession({
      ...defaultServer(),
      session: { ...fridayIntervals, id: wednesdayGym.id },
    });

    expect(screen.queryAllByTestId(/^session-set-/)).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Menu de la séance' })).toBeOnTheScreen();
  });
});
