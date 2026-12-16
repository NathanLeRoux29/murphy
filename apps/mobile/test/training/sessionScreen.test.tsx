import type { TrainingActiveProgramResponse, TrainingSessionDetail } from '@murphy/shared';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { queuedTrainingRun, queuedTrainingSets } from '../../src/reminders/app';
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
const SESSION_ROUTE = `/sessions/${wednesdayGym.id}`;
const SQUAT = 'Squat avec haltères';
const WALL_SIT = 'Chaise contre le mur';

type Answer = (request: Request) => Response | Promise<Response>;

/** What the fake server holds; each test changes what it needs, even while the screen is open. */
interface SessionServer {
  program: TrainingActiveProgramResponse;
  session: TrainingSessionDetail;
  /** The other weeks of the program, by number. */
  weeks?: Record<number, TrainingSessionDetail[]>;
  /** The answer to a read of the session; by default, `session`. */
  readSession?: Answer;
  /** The answer to a set sent; by default, the set as the server keeps it. */
  logSet?: Answer;
  /** The answer to a run noted; by default, the session done with this run. */
  logRun?: Answer;
  /** The answer to a move, a postponement or a skip; by default, `session`. */
  reschedule?: Answer;
}

function defaultServer(): SessionServer {
  return { program: activeProgram, session: wednesdayGym };
}

/** The set the server keeps for this body. */
function keptSet(request: Request): Response {
  const body = request.body as { setNumber: number; reps: number; loadKg: number };
  return json({ ...squatSetDone(body.setNumber, body.reps, body.loadKg), ...body });
}

/** The run the server keeps: the session done with it, and read so from now on. */
function keptRun(state: SessionServer): Answer {
  return (request) => {
    const body = request.body as Omit<NonNullable<TrainingSessionDetail['runLog']>, 'sessionId'>;
    state.session = {
      ...state.session,
      status: 'done',
      runLog: { sessionId: state.session.id, ...body },
    };
    return json(state.session);
  };
}

const offline: Answer = () => {
  throw new Error('coupé');
};

function answer(state: SessionServer, request: Request): Response | Promise<Response> {
  const { method, path } = request;
  if (path === '/training/program') return json(state.program);
  if (path === '/training/profile') return json({ profile: null });
  if (path === '/training/pains') return json({ pains: [] });
  if (path === SESSION_PATH && method === 'GET') {
    return state.readSession?.(request) ?? json(state.session);
  }
  if (path === `${SESSION_PATH}/sets`) return (state.logSet ?? keptSet)(request);
  if (path === `${SESSION_PATH}/run`) return (state.logRun ?? keptRun(state))(request);
  if (path === `${SESSION_PATH}/reschedule`) {
    return state.reschedule?.(request) ?? json(state.session);
  }
  const week = /^\/training\/weeks\/(\d+)$/.exec(path)?.[1];
  if (week !== undefined) {
    const weekNumber = Number(week);
    const sessions = state.weeks?.[weekNumber] ?? [];
    return json({ program: state.program.program, weekNumber, sessions });
  }
  const exercise = /^\/exercises\/([^/]+)$/.exec(path)?.[1];
  if (exercise !== undefined) return json(squat({ id: exercise }));
  if (/^\/exercises\/[^/]+\/images\/[01]$/.test(path)) return svgResponse(drawing(100));
  if (path === '/conversations') return json({ conversations: [] });
  if (path.endsWith('/messages')) return json({ messages: [] });
  if (path === '/lists') return json({ lists: [] });
  throw new Error(`Requête inattendue : ${method} ${path}`);
}

/**
 * Sunday 27 December 2026 on the phone, while the server is on Wednesday 30 (`activeProgram`):
 * what is past or today is the server's.
 */
const NOW = new Date('2026-12-27T10:00:00Z');

/** An answer of the server that waits until the test gives it. */
function deferred(): { answer: Answer; give: (response: Response) => void } {
  let give: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    give = resolve;
  });
  return { answer: () => promise, give };
}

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

function reads(requests: readonly Request[]): number {
  return requests.filter((request) => request.method === 'GET' && request.path === SESSION_PATH)
    .length;
}

/** The body of a squat's set, as the screen sends it. */
function squatBody(setNumber: number, reps: number, loadKg: number): unknown {
  return {
    sessionExerciseId: SQUAT_ROW_ID,
    setNumber,
    reps,
    loadKg,
    durationSeconds: null,
    at: expect.any(String) as unknown,
  };
}

function checkbox(name: string, setNumber: number) {
  return screen.getByRole('checkbox', {
    name: new RegExp(`^${name}, série ${String(setNumber)} faite`),
  });
}

function repsField(setNumber: number) {
  return screen.getByLabelText(`${SQUAT}, répétitions de la série ${String(setNumber)}`);
}

function loadField(setNumber: number) {
  return screen.getByLabelText(`${SQUAT}, charge de la série ${String(setNumber)}, en kg`);
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function settle(): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0);
  });
}

const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  announce.mockClear();
  useSettingsStore.setState({ settings: undefined });
  mockGivenTime.current = new Date(2026, 11, 30, 19, 15, 0, 0);
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  jest.restoreAllMocks();
});

function announced(): unknown[] {
  return announce.mock.calls.map((call) => call[0]);
}

describe('écran de séance', () => {
  it('montre le titre, le jour, les exercices et leurs séries pré-remplies, nommées', async () => {
    await openSession();

    expect(screen.getByRole('header', { name: 'Salle · bas du corps et genou' })).toBeOnTheScreen();
    expect(screen.getByText('Mer. 30 déc. · 18 h 30 · 2 exercices · 50 min')).toBeOnTheScreen();
    expect(screen.getByText('3 × 10 · repos 1 min 30')).toBeOnTheScreen();
    expect(screen.getByText('4 × 30 s · repos 1 min')).toBeOnTheScreen();
    expect(loadField(1)).toHaveDisplayValue('16');
    expect(repsField(1)).toHaveDisplayValue('10');
    expect(checkbox(SQUAT, 1)).not.toBeChecked();
    expect(screen.getAllByRole('checkbox')).toHaveLength(7);
    expect(
      screen.getByLabelText(`${WALL_SIT}, durée de la série 4, en secondes`),
    ).toHaveDisplayValue('30');
    expect(screen.getByLabelText(`${WALL_SIT}, charge de la série 4, en kg`)).toHaveDisplayValue(
      '',
    );
  });

  it('cocher envoie la série ; le repos part une fois la série notée, annoncé au début et à la fin', async () => {
    const later = deferred();
    const requests = await openSession({ ...defaultServer(), logSet: later.answer });

    await fireEvent.press(checkbox(SQUAT, 1));

    expect(checkbox(SQUAT, 1)).toBeChecked();
    expect(posts(requests, '/sets')).toEqual([squatBody(1, 10, 16)]);
    // Pas encore de repos : la série n'est ni notée ni en file.
    expect(screen.queryByTestId('session-rest')).toBeNull();

    later.give(json(squatSetDone(1, 10, 16)));
    const rest = await screen.findByTestId('session-rest');
    expect(within(rest).getByText('1:30')).toBeOnTheScreen();
    expect(announced()).toContain('Repos : 1 min 30.');

    await act(async () => {
      await jest.advanceTimersByTimeAsync(18_000);
    });
    expect(within(screen.getByTestId('session-rest')).getByText('1:12')).toBeOnTheScreen();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(73_000);
    });
    expect(screen.queryByTestId('session-rest')).toBeNull();
    expect(announced()).toContain('Repos fini.');
  });

  it('« Passer » arrête le repos', async () => {
    await openSession();
    await fireEvent.press(checkbox(SQUAT, 1));
    await screen.findByTestId('session-rest');

    await press('Passer le repos');

    expect(screen.queryByTestId('session-rest')).toBeNull();
  });

  it('un double toucher sur une case n’envoie la série qu’une fois', async () => {
    const later = deferred();
    const requests = await openSession({ ...defaultServer(), logSet: later.answer });

    const box = checkbox(SQUAT, 2);
    await fireEvent.press(box);
    await fireEvent.press(box);
    later.give(json(squatSetDone(2, 10, 16)));
    await settle();

    expect(posts(requests, '/sets')).toHaveLength(1);
  });

  it('envoie ce qui vient d’être tapé, sans attendre la fin de la saisie', async () => {
    const requests = await openSession();

    await fireEvent.changeText(repsField(2), '8');
    await fireEvent.changeText(loadField(2), '17,5');
    await fireEvent.press(checkbox(SQUAT, 2));

    await waitFor(() => {
      expect(posts(requests, '/sets')).toEqual([squatBody(2, 8, 17.5)]);
    });
    expect(loadField(2)).toHaveDisplayValue('17,5');
  });

  it.each(['12,', '12,53', 'douze'])(
    'une charge illisible (%s) revient à la précédente, et le dit',
    async (typed) => {
      await openSession();

      await fireEvent.changeText(loadField(1), typed);
      await fireEvent(loadField(1), 'endEditing');

      expect(loadField(1)).toHaveDisplayValue('16');
      const said = `« ${typed} » ne se lit pas : la charge de la série 1 de « ${SQUAT} » reste à 16.`;
      expect(screen.getByText(said)).toBeOnTheScreen();
      expect(announced()).toContain(said);
    },
  );

  it('cocher avec une valeur illisible envoie la précédente, et le dit', async () => {
    const requests = await openSession();

    await fireEvent.changeText(repsField(1), '1O');
    await fireEvent.press(checkbox(SQUAT, 1));

    await waitFor(() => {
      expect(posts(requests, '/sets')).toEqual([squatBody(1, 10, 16)]);
    });
    expect(repsField(1)).toHaveDisplayValue('10');
    expect(
      screen.getByText(
        `« 1O » ne se lit pas : les répétitions de la série 1 de « ${SQUAT} » restent à 10.`,
      ),
    ).toBeOnTheScreen();
  });

  it('une série faite corrigée repart au serveur, sans relancer le repos', async () => {
    const requests = await openSession({
      ...defaultServer(),
      session: { ...wednesdayGym, setLogs: [squatSetDone(1, 10, 16)] },
    });

    await fireEvent.changeText(repsField(1), '9');
    await fireEvent(repsField(1), 'endEditing');

    await waitFor(() => {
      expect(posts(requests, '/sets')).toEqual([squatBody(1, 9, 16)]);
    });
    expect(screen.queryByTestId('session-rest')).toBeNull();
  });

  it('une correction refusée revient à la valeur précédente, et le dit', async () => {
    await openSession({
      ...defaultServer(),
      session: { ...wednesdayGym, setLogs: [squatSetDone(1, 10, 16)] },
      logSet: () => envelope(409, 'conflict', 'Cette séance a été sautée.'),
    });

    await fireEvent.changeText(repsField(1), '9');
    await fireEvent(repsField(1), 'endEditing');

    expect(
      await screen.findByText(`Série 1 de « ${SQUAT} » non notée : Cette séance a été sautée.`),
    ).toBeOnTheScreen();
    expect(repsField(1)).toHaveDisplayValue('10');
    expect(checkbox(SQUAT, 1)).toBeChecked();
  });

  it('deux corrections de suite : seule la réponse de la dernière compte', async () => {
    const first = deferred();
    let sent = 0;
    const requests = await openSession({
      ...defaultServer(),
      session: { ...wednesdayGym, setLogs: [squatSetDone(1, 10, 16)] },
      logSet: (request) => {
        sent += 1;
        return sent === 1 ? first.answer(request) : keptSet(request);
      },
    });

    await fireEvent.changeText(repsField(1), '9');
    await fireEvent(repsField(1), 'endEditing');
    await fireEvent.changeText(repsField(1), '8');
    await fireEvent(repsField(1), 'endEditing');
    // La première réponse arrive en retard, et en échec : elle ne défait pas la seconde.
    first.give(envelope(409, 'conflict', 'Trop tard.'));

    await waitFor(() => {
      expect(posts(requests, '/sets')).toEqual([squatBody(1, 9, 16), squatBody(1, 8, 16)]);
    });
    await settle();
    expect(repsField(1)).toHaveDisplayValue('8');
    expect(screen.queryByText(/Trop tard/)).toBeNull();
  });

  it('reprend les séries déjà notées après une fermeture de l’appli', async () => {
    await openSession({
      ...defaultServer(),
      session: { ...wednesdayGym, setLogs: [squatSetDone(1, 8, 14), squatSetDone(2, 10, 16)] },
    });

    expect(checkbox(SQUAT, 1)).toBeChecked();
    expect(checkbox(SQUAT, 2)).toBeChecked();
    expect(checkbox(SQUAT, 3)).not.toBeChecked();
    expect(repsField(1)).toHaveDisplayValue('8');
    expect(loadField(1)).toHaveDisplayValue('14');
  });

  it('une série refusée se décoche, sans repos, et le message nomme la série', async () => {
    await openSession({
      ...defaultServer(),
      logSet: () => envelope(409, 'conflict', 'Cette séance a été sautée.'),
    });

    await fireEvent.press(checkbox(SQUAT, 1));

    expect(
      await screen.findByText(`Série 1 de « ${SQUAT} » non notée : Cette séance a été sautée.`),
    ).toBeOnTheScreen();
    expect(checkbox(SQUAT, 1)).not.toBeChecked();
    expect(screen.queryByTestId('session-rest')).toBeNull();
  });

  it('sans réseau, la série reste cochée, en attente d’envoi, puis part au retour du réseau', async () => {
    const state: SessionServer = { ...defaultServer(), logSet: offline };
    const requests = await openSession(state);

    await fireEvent.press(checkbox(SQUAT, 1));

    expect(await screen.findByText('en attente d’envoi')).toBeOnTheScreen();
    expect(checkbox(SQUAT, 1)).toBeChecked();
    expect(checkbox(SQUAT, 1)).toHaveProp(
      'accessibilityLabel',
      `${SQUAT}, série 1 faite, en attente d’envoi`,
    );
    expect(screen.getByTestId('session-rest')).toBeOnTheScreen();
    expect([...queuedTrainingSets(wednesdayGym.id).keys()]).toEqual([`${SQUAT_ROW_ID}#1`]);

    // Le réseau revient : la file est rejouée.
    state.logSet = keptSet;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30_000);
    });

    await waitFor(() => {
      expect(screen.queryByText('en attente d’envoi')).toBeNull();
    });
    expect(posts(requests, '/sets')).toEqual([squatBody(1, 10, 16), squatBody(1, 10, 16)]);
    expect(queuedTrainingSets(wednesdayGym.id).size).toBe(0);
    expect(checkbox(SQUAT, 1)).toBeChecked();
  });

  it('une série en file refusée au rejeu se décoche et le dit', async () => {
    const state: SessionServer = { ...defaultServer(), logSet: offline };
    await openSession(state);
    await fireEvent.press(checkbox(SQUAT, 1));
    await screen.findByText('en attente d’envoi');

    state.logSet = () => envelope(409, 'conflict', 'Cette séance a été sautée.');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30_000);
    });

    expect(
      await screen.findByText(`Série 1 de « ${SQUAT} » non notée : Cette séance a été sautée.`),
    ).toBeOnTheScreen();
    expect(checkbox(SQUAT, 1)).not.toBeChecked();
    expect(queuedTrainingSets(wednesdayGym.id).size).toBe(0);
  });

  it.each([
    ['sautée', 'skipped', 'Séance sautée.'],
    ['faite', 'done', 'Séance faite.'],
  ] as const)('une séance %s ne se coche plus', async (_name, status, said) => {
    await openSession({ ...defaultServer(), session: { ...wednesdayGym, status } });

    expect(screen.getByText(said)).toBeOnTheScreen();
    expect(checkbox(SQUAT, 1)).toBeDisabled();
    expect(repsField(1)).toHaveProp('editable', false);
  });

  it('un exercice du catalogue ouvre sa fiche, avec le conseil lu dans la séance', async () => {
    const requests = await openSession();

    await press(`${SQUAT}, ouvrir la fiche`);

    await screen.findByTestId('exercise-content');
    expect(screen).toHavePathname(`/exercises/${SQUAT_ID}`);
    expect(await screen.findByTestId('exercise-pain-tip')).toHaveTextContent(SQUAT_TIP);
    expect(reads(requests)).toBeGreaterThan(1);
  });

  it('un exercice libre n’a pas de fiche : son conseil est sous lui', async () => {
    await openSession();

    expect(screen.queryByRole('button', { name: /Chaise contre le mur/ })).toBeNull();
    expect(screen.getByText(WALL_SIT_TIP)).toBeOnTheScreen();
  });

  it('une relecture en échec garde la séance affichée, le repos et les valeurs, et le dit', async () => {
    const state = defaultServer();
    await openSession(state);
    await fireEvent.changeText(repsField(3), '7');
    await fireEvent.press(checkbox(SQUAT, 1));
    await screen.findByTestId('session-rest');

    state.readSession = () => envelope(500, 'internal', 'Le serveur a eu un souci.');
    await press(`${SQUAT}, ouvrir la fiche`);
    await screen.findByTestId('exercise-content');
    await act(() => {
      router.back();
    });

    expect(
      await screen.findByText('La séance n’a pas pu être relue : Le serveur a eu un souci.'),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('session-content')).toBeOnTheScreen();
    expect(screen.getByTestId('session-rest')).toBeOnTheScreen();
    expect(checkbox(SQUAT, 1)).toBeChecked();
    expect(repsField(3)).toHaveDisplayValue('7');
  });

  it('« Terminer la séance » ouvre « C’était comment ? », et « Retour » ramène à la séance', async () => {
    serve(fetchMock, BASE, (request) => answer(defaultServer(), request));
    jest.setSystemTime(NOW);
    await renderRouter('./src/app', { initialUrl: '/training' });
    await screen.findByTestId('training-content');
    await press(/^mercredi 30, Salle/);
    await screen.findByTestId('session-content');

    await press('Terminer la séance');

    expect(await screen.findByTestId('feeling-content')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/feeling/${wednesdayGym.id}`);
    await press('Retour');
    expect(await screen.findByTestId('session-content')).toBeOnTheScreen();
  });

  it('une séance faite sans ressenti propose « Mon ressenti »', async () => {
    await openSession({ ...defaultServer(), session: { ...wednesdayGym, status: 'done' } });
    expect(screen.queryByRole('button', { name: 'Terminer la séance' })).toBeNull();

    await press('Mon ressenti');
    expect(await screen.findByTestId('feeling-content')).toBeOnTheScreen();
  });

  it('un double appui sur « Terminer la séance » n’ouvre « C’était comment ? » qu’une fois', async () => {
    await openSession();

    const finish = screen.getByRole('button', { name: 'Terminer la séance' });
    await fireEvent.press(finish);
    await fireEvent.press(finish);
    await screen.findByTestId('feeling-content');
    await press('Retour');

    expect(await screen.findByTestId('session-content')).toBeOnTheScreen();
    expect(screen).toHavePathname(SESSION_ROUTE);
  });

  it('un double appui sur « Mon ressenti » n’ouvre « C’était comment ? » qu’une fois', async () => {
    await openSession({ ...defaultServer(), session: { ...wednesdayGym, status: 'done' } });

    const feeling = screen.getByRole('button', { name: 'Mon ressenti' });
    await fireEvent.press(feeling);
    await fireEvent.press(feeling);
    await screen.findByTestId('feeling-content');
    await press('Retour');

    expect(await screen.findByTestId('session-content')).toBeOnTheScreen();
    expect(screen).toHavePathname(SESSION_ROUTE);
  });

  it('revenu de « C’était comment ? », « Terminer la séance » l’ouvre de nouveau', async () => {
    await openSession();

    await press('Terminer la séance');
    await screen.findByTestId('feeling-content');
    await press('Retour');
    await screen.findByTestId('session-content');
    await press('Terminer la séance');

    expect(await screen.findByTestId('feeling-content')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/feeling/${wednesdayGym.id}`);
  });

  it('une séance faite avec son ressenti ne le redemande pas', async () => {
    await openSession({
      ...defaultServer(),
      session: {
        ...wednesdayGym,
        status: 'done',
        feedback: {
          sessionId: wednesdayGym.id,
          difficulty: 7,
          form: 'normal',
          note: null,
          at: '2026-12-30T19:30:00.000Z',
        },
      },
    });

    expect(screen.getByText('Séance faite.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Mon ressenti' })).toBeNull();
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

  it('grise les jours passés selon le jour du serveur, et ceux déjà pris', async () => {
    // Le téléphone est au dimanche 27 : pour lui, lundi 28 et mardi 29 seraient à venir.
    await openMenu();

    expect(screen.getByRole('button', { name: 'lundi 28, passé' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'mardi 29, passé' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'mercredi 30, jour de la séance' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'vendredi 1, déjà une séance' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'jeudi 31' })).toBeEnabled();
  });

  it('nomme chaque jour par son état, et le bouton qui déplace, pour les parcours e2e', async () => {
    await openMenu();

    expect(screen.getAllByTestId('session-move-day-past')).toHaveLength(2);
    expect(screen.getByTestId('session-move-day-current')).toBeDisabled();
    expect(screen.getByTestId('session-move-day-busy')).toBeDisabled();
    const [firstFree] = screen.getAllByTestId('session-move-day-free');
    expect(firstFree).toHaveProp('accessibilityLabel', 'jeudi 31');
    expect(screen.getByTestId('session-move-confirm')).toBeDisabled();
  });

  it('déplace en renvoyant l’heure ; l’avis s’efface après quelques secondes', async () => {
    const state = defaultServer();
    const requests = await openMenu({
      ...state,
      reschedule: () => {
        state.session = { ...wednesdayGym, day: '2026-12-31', originalDay: '2026-12-30' };
        return json(state.session);
      },
      readSession: () => json(state.session),
    });

    expect(screen.getByRole('button', { name: /^Déplacer à/ })).toBeDisabled();
    await press('jeudi 31');
    await press('Déplacer à jeudi 31 décembre, 18 h 30');

    expect(await screen.findByText('Séance déplacée au jeudi 31 décembre.')).toBeOnTheScreen();
    expect(posts(requests, '/reschedule')).toEqual([
      { action: 'move', day: '2026-12-31', time: '18:30' },
    ]);
    expect(screen.queryByTestId('session-menu')).toBeNull();
    expect(screen.getByText('Jeu. 31 déc. · 18 h 30 · 2 exercices · 50 min')).toBeOnTheScreen();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(6_000);
    });
    expect(screen.queryByText('Séance déplacée au jeudi 31 décembre.')).toBeNull();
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
    const requests = await openMenu({
      ...defaultServer(),
      session: { ...wednesdayGym, time: null },
    });

    expect(screen.getByRole('button', { name: 'Heure, aucune' })).toBeOnTheScreen();
    await press('jeudi 31');
    await press('Déplacer à jeudi 31 décembre');

    await waitFor(() => {
      expect(posts(requests, '/reschedule')).toEqual([
        { action: 'move', day: '2026-12-31', time: null },
      ]);
    });
  });

  it('reporte une seule fois : double appui, puis menu fermé et rouvert pendant l’envoi', async () => {
    const later = deferred();
    const moved = { ...wednesdayGym, weekNumber: 4, day: '2027-01-06', originalDay: '2026-12-30' };
    const state: SessionServer = {
      ...defaultServer(),
      reschedule: later.answer,
      weeks: { 4: [moved] },
    };
    const requests = await openMenu(state);

    await press('Reporter à la semaine prochaine');
    await press('Reporter à la semaine prochaine');
    await fireEvent(screen.getByTestId('session-menu'), 'requestClose');
    expect(screen.queryByTestId('session-menu')).toBeNull();
    await press('Menu de la séance');
    expect(screen.getByRole('button', { name: 'Reporter à la semaine prochaine' })).toBeDisabled();
    await press('Reporter à la semaine prochaine');
    expect(posts(requests, '/reschedule')).toEqual([{ action: 'postpone' }]);

    state.session = moved;
    later.give(json(moved));
    expect(await screen.findByText('Séance reportée au mercredi 6 janvier.')).toBeOnTheScreen();
    expect(posts(requests, '/reschedule')).toHaveLength(1);

    // Relue après le report : le menu montre la semaine où elle est maintenant.
    await press('Menu de la séance');
    expect(
      await screen.findByRole('button', { name: 'mercredi 6, jour de la séance' }),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'jeudi 7' })).toBeEnabled();
  });

  it('après un échec réseau, relit la séance avant de permettre un nouvel essai', async () => {
    const reread = deferred();
    const state: SessionServer = { ...defaultServer(), reschedule: offline };
    const requests = await openMenu(state);
    const before = reads(requests);
    state.readSession = reread.answer;

    await press('Reporter à la semaine prochaine');

    expect(
      await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    expect(reads(requests)).toBe(before + 1);
    expect(screen.getByRole('button', { name: 'Reporter à la semaine prochaine' })).toBeDisabled();

    reread.give(json(wednesdayGym));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reporter à la semaine prochaine' })).toBeEnabled();
    });
  });

  it('« Sauter » demande une confirmation', async () => {
    const state = defaultServer();
    const requests = await openMenu({
      ...state,
      reschedule: () => {
        state.session = { ...wednesdayGym, status: 'skipped' };
        return json(state.session);
      },
      readSession: () => json(state.session),
    });

    await press('Sauter cette séance');
    expect(screen.getByText('Sauter cette séance ?')).toBeOnTheScreen();
    expect(posts(requests, '/reschedule')).toEqual([]);
    await press('Annuler');
    expect(screen.queryByText('Sauter cette séance ?')).toBeNull();

    await press('Sauter cette séance');
    await press('Oui, sauter');

    expect(await screen.findByText('Séance sautée.')).toBeOnTheScreen();
    expect(posts(requests, '/reschedule')).toEqual([{ action: 'skip' }]);
    expect(checkbox(SQUAT, 1)).toBeDisabled();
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

  it('« Remplacer un exercice » ferme le menu et demande une variante à Murphy', async () => {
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
    await press(`Remplacer « ${SQUAT} »`);

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(screen.queryByTestId('session-menu')).toBeNull();
    expect(sendFirst).toHaveBeenCalledWith(
      CONVERSATION_ID,
      `Dans ma séance « Salle · bas du corps et genou » du mercredi 30 décembre, propose-moi une variante pour « ${SQUAT} ».`,
    );
  });

  it('une séance faite n’a pas de menu', async () => {
    await openSession({ ...defaultServer(), session: { ...wednesdayGym, status: 'done' } });

    expect(screen.queryByRole('button', { name: 'Menu de la séance' })).toBeNull();
  });

  it('une course montre son menu, sans séries', async () => {
    await openSession({ ...defaultServer(), session: { ...fridayIntervals, id: wednesdayGym.id } });

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Menu de la séance' })).toBeOnTheScreen();
  });
});

describe('sortie de course (#332)', () => {
  const block = {
    durationSeconds: null,
    distanceMeters: null,
    repetitions: null,
  };
  const intervals: TrainingSessionDetail = {
    ...fridayIntervals,
    id: wednesdayGym.id,
    why: 'Réveiller la vitesse sans trop de fatigue : 10 minutes vite au total, en petits morceaux.',
    runBlocks: [
      {
        ...block,
        label: 'Échauffement',
        durationSeconds: 900,
        paceMinSecondsPerKm: 410,
        paceMaxSecondsPerKm: 435,
        expectedFeeling: 'tu peux parler',
      },
      {
        ...block,
        label: '1 min vite, 1 min trot',
        durationSeconds: 60,
        repetitions: 10,
        paceMinSecondsPerKm: 320,
        paceMaxSecondsPerKm: 340,
        expectedFeeling: 'dur mais contrôlé, 7/10',
      },
      {
        ...block,
        label: 'Retour au calme',
        distanceMeters: 1_500,
        paceMinSecondsPerKm: 420,
        paceMaxSecondsPerKm: 420,
        expectedFeeling: 'ou marche',
      },
    ],
  };

  function runServer(over: Partial<SessionServer> = {}): SessionServer {
    return { ...defaultServer(), session: intervals, ...over };
  }

  async function fill(label: string | RegExp, text: string): Promise<void> {
    await fireEvent.changeText(screen.getByLabelText(label), text);
  }

  async function openForm(state: SessionServer = runServer()): Promise<Request[]> {
    const requests = await openSession(state);
    await press('Noter ma sortie');
    await screen.findByTestId('run-form');
    return requests;
  }

  it('montre les blocs avec leur allure et leur ressenti, et « Pourquoi cette séance »', async () => {
    await openSession(runServer());

    const blocks = screen.getByTestId('run-blocks');
    expect(within(blocks).getByText('15 min')).toBeOnTheScreen();
    expect(within(blocks).getByText('Échauffement')).toBeOnTheScreen();
    expect(within(blocks).getByText('6:50 – 7:15 /km · tu peux parler')).toBeOnTheScreen();
    expect(within(blocks).getByText('10 ×')).toBeOnTheScreen();
    expect(
      within(blocks).getByText('1 min · 5:20 – 5:40 /km · dur mais contrôlé, 7/10'),
    ).toBeOnTheScreen();
    expect(within(blocks).getByText('1,5 km')).toBeOnTheScreen();
    expect(within(blocks).getByText('7:00 /km · ou marche')).toBeOnTheScreen();
    expect(screen.getByText('Pourquoi cette séance')).toBeOnTheScreen();
    expect(screen.getByText(intervals.why ?? '')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Noter ma sortie' })).toBeOnTheScreen();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });

  it('« Ma sortie » calcule l’allure, envoie la sortie, puis demande le ressenti', async () => {
    const requests = await openForm();

    expect(screen.getByLabelText('Fractions tenues, sur 10')).toBeOnTheScreen();
    expect(screen.getByTestId('run-pace')).toHaveTextContent('—');
    await fill('Distance, en km', '7,4');
    await fill(/^Durée/, '46:20');
    expect(screen.getByTestId('run-pace')).toHaveTextContent('6:16 /km · calculée');
    await fill('Dénivelé positif, en m', '40');
    await fill('Fractions tenues, sur 10', '10');
    await fill('Un mot sur la sortie (facultatif)', ' genou ok ');
    await press('Enregistrer ma sortie');

    expect(await screen.findByTestId('feeling-content')).toBeOnTheScreen();
    expect(posts(requests, '/run')).toEqual([
      {
        distanceMeters: 7_400,
        durationSeconds: 2_780,
        elevationGainMeters: 40,
        intervalsDone: 10,
        note: 'genou ok',
      },
    ]);
  });

  it('un double appui sur « Enregistrer ma sortie » n’envoie qu’une sortie', async () => {
    const state = runServer();
    const later = deferred();
    const requests = await openForm({ ...state, logRun: later.answer });
    await fill(/^Durée/, '46:20');

    const save = screen.getByRole('button', { name: 'Enregistrer ma sortie' });
    await fireEvent.press(save);
    await fireEvent.press(save);
    later.give(json({ ...intervals, status: 'done' }));
    await settle();

    expect(posts(requests, '/run')).toHaveLength(1);
  });

  it('refuse une saisie illisible ou absurde, champ par champ, sans rien envoyer', async () => {
    const requests = await openForm();

    await press('Enregistrer ma sortie');
    expect(screen.getByText('Durée : elle est obligatoire.')).toBeOnTheScreen();

    await fill('Distance, en km', 'sept');
    await fill(/^Durée/, '46:7');
    await fill('Fractions tenues, sur 10', '12');
    await press('Enregistrer ma sortie');
    expect(screen.getByText('Distance : écris des kilomètres, par exemple 7,4.')).toBeOnTheScreen();
    expect(
      screen.getByText('Durée : écris-la en minutes, en mm:ss ou en h:mm:ss, par exemple 46:20.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Fractions tenues : 10 au plus.')).toBeOnTheScreen();
    expect(announced()).toContain('Distance : écris des kilomètres, par exemple 7,4.');

    await fill('Distance, en km', '42');
    await fill(/^Durée/, '1:00:00');
    await fill('Fractions tenues, sur 10', '');
    await press('Enregistrer ma sortie');
    expect(
      screen.getByText(
        'Allure de 1:26 /km : plus rapide que possible, vérifie la distance et la durée.',
      ),
    ).toBeOnTheScreen();
    expect(posts(requests, '/run')).toEqual([]);
    expect(screen.getByTestId('run-form')).toBeOnTheScreen();
  });

  it('« Fermer » garde ce qui a été tapé, sans rien envoyer', async () => {
    const requests = await openForm();
    await fill(/^Durée/, '46:20');

    await press('Fermer');
    expect(screen.queryByTestId('run-form')).toBeNull();
    await press('Noter ma sortie');

    expect(screen.getByLabelText(/^Durée/)).toHaveDisplayValue('46:20');
    expect(posts(requests, '/run')).toEqual([]);
  });

  it('un refus du serveur reste dans « Ma sortie », qui reste ouverte', async () => {
    const state = runServer({
      logRun: () => envelope(409, 'conflict', 'Cette séance est sautée : elle ne se note pas.'),
    });
    await openForm(state);
    await fill(/^Durée/, '30');

    await press('Enregistrer ma sortie');

    expect(
      await screen.findByText('Sortie non notée : Cette séance est sautée : elle ne se note pas.'),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('run-form')).toBeOnTheScreen();
    expect(queuedTrainingRun(intervals.id)).toBeNull();
  });

  it('sans réseau, la sortie attend dans la file, puis part au retour du réseau', async () => {
    const state = runServer({ logRun: offline });
    const requests = await openForm(state);
    await fill('Distance, en km', '7,4');
    await fill(/^Durée/, '46:20');

    await press('Enregistrer ma sortie');

    expect(await screen.findByText('Ma sortie · en attente d’envoi')).toBeOnTheScreen();
    expect(screen.getByText('7,4 km · 46 min · 6:16 /km')).toBeOnTheScreen();
    expect(screen.queryByTestId('run-form')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Noter ma sortie' })).toBeNull();
    expect(queuedTrainingRun(intervals.id)).toMatchObject({ durationSeconds: 2_780 });

    // Le réseau revient : la file est rejouée, puis la séance relue.
    state.logRun = keptRun(state);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30_000);
    });

    expect(await screen.findByText('Séance faite.')).toBeOnTheScreen();
    expect(screen.queryByText('Ma sortie · en attente d’envoi')).toBeNull();
    expect(screen.getByText('7,4 km · 46 min · 6:16 /km')).toBeOnTheScreen();
    expect(posts(requests, '/run')).toHaveLength(2);
    expect(queuedTrainingRun(intervals.id)).toBeNull();
  });

  it('une sortie en file refusée au rejeu le dit, et peut se noter de nouveau', async () => {
    const state = runServer({ logRun: offline });
    await openForm(state);
    await fill(/^Durée/, '30');
    await press('Enregistrer ma sortie');
    await screen.findByText('Ma sortie · en attente d’envoi');

    state.logRun = () =>
      envelope(409, 'conflict', 'Cette séance est sautée : elle ne se note pas.');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30_000);
    });

    expect(
      await screen.findByText('Sortie non notée : Cette séance est sautée : elle ne se note pas.'),
    ).toBeOnTheScreen();
    expect(screen.queryByText('Ma sortie · en attente d’envoi')).toBeNull();
    expect(screen.getByRole('button', { name: 'Noter ma sortie' })).toBeOnTheScreen();
    expect(queuedTrainingRun(intervals.id)).toBeNull();
  });

  it('une course faite montre sa sortie notée, sans bouton pour la noter', async () => {
    await openSession(
      runServer({
        session: {
          ...intervals,
          status: 'done',
          runLog: {
            sessionId: intervals.id,
            distanceMeters: 7_400,
            durationSeconds: 2_780,
            elevationGainMeters: 40,
            intervalsDone: 10,
            note: 'genou ok',
          },
        },
      }),
    );

    expect(screen.getByText('Ma sortie')).toBeOnTheScreen();
    expect(
      screen.getByText('7,4 km · 46 min · 6:16 /km · 40 m D+ · 10 fractions sur 10'),
    ).toBeOnTheScreen();
    expect(screen.getByText('genou ok')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Noter ma sortie' })).toBeNull();
    // Its feeling not given yet: it can be.
    expect(screen.getByRole('button', { name: 'Mon ressenti' })).toBeOnTheScreen();
  });
});
