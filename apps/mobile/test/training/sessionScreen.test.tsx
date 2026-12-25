import type { TrainingActiveProgramResponse, TrainingSessionDetail } from '@murphy/shared';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { scheduleNotificationAsync } from 'expo-notifications';
import { Directory, Paths } from 'expo-file-system';
import { AccessibilityInfo, DeviceEventEmitter, Vibration } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import {
  queuedTrainingRun,
  queuedTrainingSets,
  sendTrainingFeedback,
  syncAppReminders,
} from '../../src/reminders/app';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useOfflineBandStore } from '../../src/state/offlineBand';
import { weekCopy, weekCopyFile } from '../../src/training/weekCopy';
import { chatOutbox, NEW_DISCUSSIONS } from '../../src/state/chatOutbox';
import { exerciseCopy, exerciseCopyDirectory } from '../../src/training/exerciseCopy';
import { useMessageStore } from '../../src/state/messages';
import { useSessionTimer } from '../../src/components/sessionTimer';
import { spacing } from '../../src/theme';
import { expoNotificationsMemory, resetExpoNotifications } from '../expoNotificationsStandIn';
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
const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));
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
  /** The answer to a feeling sent; by default, the session done. */
  feedback?: Answer;
  /** No network for the training (#463): its every request fails before the server. */
  down?: boolean;
  /** A Wi-Fi without Internet (#463): the requests of the training never end. */
  stalled?: boolean;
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
  if (state.down === true && (path.startsWith('/training/') || path === '/health')) {
    throw new Error('coupé');
  }
  if (state.stalled === true && path.startsWith('/training/')) {
    return new Promise<Response>(() => undefined);
  }
  if (path === '/health') return json({ status: 'ok', model: 'glm-5' });
  if (path === '/training/program') return json(state.program);
  if (path === '/training/profile') return json({ profile: null });
  if (path === '/training/pains') return json({ pains: [] });
  if (path === SESSION_PATH && method === 'GET') {
    return state.readSession?.(request) ?? json(state.session);
  }
  if (path === `${SESSION_PATH}/sets`) return (state.logSet ?? keptSet)(request);
  if (path === `${SESSION_PATH}/run`) return (state.logRun ?? keptRun(state))(request);
  if (path === `${SESSION_PATH}/feedback`) {
    return state.feedback?.(request) ?? json({ ...state.session, status: 'done' });
  }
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
  resetExpoNotifications();
  seedSettings();
  fetchMock.mockReset();
  announce.mockClear();
  useSettingsStore.setState({ settings: undefined });
  useConversationStore.setState({ connectivity: 'online' });
  useOfflineBandStore.setState({ screens: 0 });
  const copy = weekCopyFile();
  if (copy.exists) copy.delete();
  mockGivenTime.current = new Date(2026, 11, 30, 19, 15, 0, 0);
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(async () => {
  jest.restoreAllMocks();
  useSessionTimer.getState().clear(wednesdayGym.id);
  // The keyboard of a test never stays open for the next one.
  await emitKeyboard('Hide', 800, 0);
});

/** The keyboard events, sent on both platforms (iOS listens to `will`, Android to `did`). */
async function emitKeyboard(name: 'Show' | 'Hide', screenY: number, height: number) {
  const event = {
    duration: 0,
    easing: 'keyboard',
    endCoordinates: { screenX: 0, screenY, width: 400, height },
    startCoordinates: { screenX: 0, screenY: screenY + height, width: 400, height },
    isEventFromThisApp: true,
  };
  await act(async () => {
    DeviceEventEmitter.emit(`keyboardWill${name}`, event);
    DeviceEventEmitter.emit(`keyboardDid${name}`, event);
    await Promise.resolve();
  });
}

/** Lays the screen out over an 800 px display, then opens a keyboard over its bottom part. */
async function showKeyboard(keyboardHeight: number): Promise<void> {
  await fireEvent(screen.getByTestId('session-screen'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
    persist: () => undefined,
  });
  await emitKeyboard('Show', 800 - keyboardHeight, keyboardHeight);
}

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

  it('cocher envoie la série ; le repos part dès le coche, sans attendre la réponse, annoncé au début et à la fin (#517)', async () => {
    const later = deferred();
    const requests = await openSession({ ...defaultServer(), logSet: later.answer });

    await fireEvent.press(checkbox(SQUAT, 1));

    expect(checkbox(SQUAT, 1)).toBeChecked();
    expect(posts(requests, '/sets')).toEqual([squatBody(1, 10, 16)]);
    // La réponse n'est pas arrivée (une synchronisation peut la retenir) : le repos part déjà.
    const rest = screen.getByTestId('session-rest');
    expect(within(rest).getByText('1:30')).toBeOnTheScreen();
    expect(announced()).toContain('Repos : 1 min 30.');

    later.give(json(squatSetDone(1, 10, 16)));
    await settle();
    expect(within(screen.getByTestId('session-rest')).getByText('1:30')).toBeOnTheScreen();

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

  it('deux séries cochées de suite : le refus de la première n’arrête pas le repos de la seconde', async () => {
    const first = deferred();
    const state: SessionServer = { ...defaultServer(), logSet: first.answer };
    await openSession(state);

    await fireEvent.press(checkbox(SQUAT, 1));
    await wait(1_000);
    state.logSet = keptSet;
    await fireEvent.press(checkbox(SQUAT, 2));
    await settle();
    first.give(envelope(409, 'conflict', 'Cette séance a été sautée.'));

    expect(
      await screen.findByText(`Série 1 de « ${SQUAT} » non notée : Cette séance a été sautée.`),
    ).toBeOnTheScreen();
    expect(within(screen.getByTestId('session-rest')).getByText('1:30')).toBeOnTheScreen();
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

  it('une série refusée se décoche, son repos s’arrête, et le message nomme la série', async () => {
    const later = deferred();
    await openSession({ ...defaultServer(), logSet: later.answer });

    await fireEvent.press(checkbox(SQUAT, 1));
    expect(screen.getByTestId('session-rest')).toBeOnTheScreen();
    later.give(envelope(409, 'conflict', 'Cette séance a été sautée.'));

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

  it('le clavier ouvert, l’écran s’arrête au-dessus de lui, sans la marge de la barre de gestes (#517)', async () => {
    await openSession();

    await fireEvent(loadField(3), 'focus');
    await showKeyboard(300);

    // En « padding », la marge basse de l'écran vaut la part de l'écran couverte par le clavier.
    expect(screen.getByTestId('session-screen')).toHaveStyle({ paddingBottom: 300 });
    // Le clavier couvre déjà la barre de gestes.
    expect(screen.getByTestId('session-content')).toHaveProp(
      'contentContainerStyle',
      expect.arrayContaining([{ paddingBottom: spacing[4] }]),
    );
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

    expect(screen.queryByRole('button', { name: `${WALL_SIT}, ouvrir la fiche` })).toBeNull();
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

  it('montre les 9 jours d’une semaine 1 commencée un samedi, en lignes de 7 au plus', async () => {
    const saturdayWeek = { ...wednesdayGym, weekNumber: 1, day: '2026-12-23' };
    const requests = await openMenu({
      program: {
        ...activeProgram,
        program: activeProgram.program && { ...activeProgram.program, startDay: '2026-12-19' },
        currentWeek: 1,
        sessions: [saturdayWeek],
        today: '2026-12-20',
      },
      session: saturdayWeek,
    });

    const rows = screen.getAllByTestId('session-move-days-row');
    expect(rows.map((row) => within(row).queryAllByRole('button').length)).toEqual([7, 2]);
    expect(screen.getByRole('button', { name: 'samedi 19, passé' })).toBeDisabled();
    await press('dimanche 27');
    await press('Déplacer à dimanche 27 décembre, 18 h 30');
    await waitFor(() => {
      expect(posts(requests, '/reschedule')).toEqual([
        { action: 'move', day: '2026-12-27', time: '18:30' },
      ]);
    });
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

/** The body of a set of the wall sit, as the screen sends it. */
function wallSitBody(setNumber: number, durationSeconds: number): unknown {
  return {
    sessionExerciseId: WALL_SIT_ROW_ID,
    setNumber,
    reps: null,
    loadKg: null,
    durationSeconds,
    at: expect.any(String) as unknown,
  };
}

/** The sounds scheduled at the end of a set timed. */
function workRings(): unknown[] {
  return [...expoNotificationsMemory.scheduled.values()]
    .map((request) => request.content as { title: unknown; data: { murphy?: unknown } })
    .filter((content) => content.data.murphy === 'training-work')
    .map((content) => content.title);
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

describe('bandeau du repos (#406)', () => {
  it('reste fixé en bas de l’écran, hors de la liste qui défile, au-dessus de la barre de gestes', async () => {
    await openSession();
    const content = screen.getByTestId('session-content');
    expect(content).toHaveProp(
      'contentContainerStyle',
      expect.arrayContaining([{ paddingBottom: INSETS.bottom + spacing[4] }]),
    );

    await fireEvent.press(checkbox(SQUAT, 1));
    const band = await screen.findByTestId('session-rest');

    expect(within(content).queryByTestId('session-rest')).toBeNull();
    expect(within(band).getByText('Repos')).toBeOnTheScreen();
    expect(within(band).getByText('1:30')).toBeOnTheScreen();
    expect(within(band).getByRole('button', { name: 'Passer le repos' })).toBeOnTheScreen();
    expect(band).toHaveStyle({ paddingBottom: INSETS.bottom });
    // Le bandeau couvre la barre de gestes : la liste s'arrête au-dessus de lui.
    expect(screen.getByTestId('session-content')).toHaveProp(
      'contentContainerStyle',
      expect.arrayContaining([{ paddingBottom: spacing[4] }]),
    );
  });

  it('suit dans la fiche d’un exercice ouverte depuis la séance, et « Passer » l’y arrête', async () => {
    await openSession();
    await fireEvent.press(checkbox(SQUAT, 1));
    await screen.findByTestId('session-rest');

    await press(`${SQUAT}, ouvrir la fiche`);
    const sheet = await screen.findByTestId('exercise-screen');
    await screen.findByTestId('exercise-content');
    await wait(18_000);

    const band = within(sheet).getByTestId('session-rest');
    expect(within(band).getByText('1:12')).toBeOnTheScreen();
    expect(within(sheet).getByTestId('exercise-content')).toHaveProp(
      'contentContainerStyle',
      expect.arrayContaining([{ paddingBottom: spacing[4] }]),
    );

    await fireEvent.press(within(band).getByRole('button', { name: 'Passer le repos' }));
    expect(within(sheet).queryByTestId('session-rest')).toBeNull();
    await act(() => {
      router.back();
    });
    expect(screen.queryByTestId('session-rest')).toBeNull();
  });

  it('la séance quittée, le repos s’arrête avec elle', async () => {
    await openSession();
    await fireEvent.press(checkbox(SQUAT, 1));
    await screen.findByTestId('session-rest');

    await press('Retour');
    await screen.findByTestId('training-content');

    expect(useSessionTimer.getState().timer).toBeNull();
  });
});

describe('minuteur d’un exercice en temps (#407)', () => {
  function launch(setNumber: number) {
    return screen.getByRole('button', {
      name: `Lancer 30 s pour la série ${String(setNumber)} de « ${WALL_SIT} »`,
    });
  }

  it('à l’ouverture de la séance, une sonnerie orpheline d’une série d’avant est retirée', async () => {
    await scheduleNotificationAsync({
      identifier: 'training-work',
      content: {
        title: `${WALL_SIT} : série 1 finie`,
        body: '',
        data: { murphy: 'training-work' },
      },
      trigger: null,
    });

    await openSession();
    await settle();

    expect(workRings()).toEqual([]);
  });

  it('le décompte est annoncé une fois au lancement', async () => {
    await openSession();
    announce.mockClear();

    await fireEvent.press(launch(1));
    await wait(2_000);

    expect(announced()).toEqual(['Décompte : 3.']);
  });

  it('un exercice en répétitions n’en a pas ; un exercice en temps, pour sa série en cours', async () => {
    await openSession();

    expect(screen.getAllByRole('button', { name: /^Lancer / })).toHaveLength(1);
    expect(within(launch(1)).getByText('Lancer 30 s')).toBeOnTheScreen();
  });

  it('décompte 3-2-1, le temps descend dans le bandeau ; à la fin, vibre, sonne, note la série et lance le repos', async () => {
    // Le preset de React Native en fait déjà une fonction factice, partagée par tous les tests.
    const vibrate = jest.spyOn(Vibration, 'vibrate');
    vibrate.mockClear();
    const requests = await openSession();

    await fireEvent.press(launch(1));

    const countdown = screen.getByTestId('session-work');
    expect(within(countdown).getByText(WALL_SIT)).toBeOnTheScreen();
    expect(within(countdown).getByText('3')).toBeOnTheScreen();
    expect(
      within(countdown).getByRole('button', { name: 'Annuler le minuteur' }),
    ).toBeOnTheScreen();
    await wait(1_000);
    expect(within(screen.getByTestId('session-work')).getByText('2')).toBeOnTheScreen();

    await wait(2_000);
    const work = screen.getByTestId('session-work');
    expect(within(work).getByText('0:30')).toBeOnTheScreen();
    expect(within(work).getByRole('button', { name: 'Arrêter le minuteur' })).toBeOnTheScreen();
    expect(within(work).getByText('Arrêter')).toBeOnTheScreen();
    expect(workRings()).toEqual([`${WALL_SIT} : série 1 finie`]);
    // Un seul minuteur à la fois.
    expect(launch(1)).toBeDisabled();

    await wait(12_000);
    expect(within(screen.getByTestId('session-work')).getByText('0:18')).toBeOnTheScreen();

    await wait(18_000);
    expect(screen.queryByTestId('session-work')).toBeNull();
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(posts(requests, '/sets')).toEqual([wallSitBody(1, 30)]);
    expect(checkbox(WALL_SIT, 1)).toBeChecked();
    const rest = await screen.findByTestId('session-rest');
    expect(within(rest).getByText('1:00')).toBeOnTheScreen();
    expect(announced()).toContain('Repos : 1 min.');
    // La série suivante devient celle du bouton.
    expect(launch(2)).toBeEnabled();
  });

  it('« Arrêter » avant la fin note le temps tenu, et retire la sonnerie', async () => {
    // Le preset de React Native en fait déjà une fonction factice, partagée par tous les tests.
    const vibrate = jest.spyOn(Vibration, 'vibrate');
    vibrate.mockClear();
    const requests = await openSession();
    await fireEvent.press(launch(1));
    await wait(3_000 + 12_000);

    await fireEvent.press(screen.getByRole('button', { name: 'Arrêter le minuteur' }));

    expect(screen.queryByTestId('session-work')).toBeNull();
    expect(workRings()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
    expect(await screen.findByTestId('session-rest')).toBeOnTheScreen();
    expect(posts(requests, '/sets')).toEqual([wallSitBody(1, 12)]);
    expect(
      screen.getByLabelText(`${WALL_SIT}, durée de la série 1, en secondes`),
    ).toHaveDisplayValue('12');
  });

  it('« Annuler » pendant le décompte ne note rien', async () => {
    const requests = await openSession();
    await fireEvent.press(launch(1));
    await wait(1_000);

    await fireEvent.press(screen.getByRole('button', { name: 'Annuler le minuteur' }));
    await wait(40_000);

    expect(screen.queryByTestId('session-work')).toBeNull();
    expect(posts(requests, '/sets')).toEqual([]);
    expect(checkbox(WALL_SIT, 1)).not.toBeChecked();
  });

  it('la durée tapée dans la série est celle du minuteur', async () => {
    await openSession();
    const duration = screen.getByLabelText(`${WALL_SIT}, durée de la série 1, en secondes`);
    await fireEvent.changeText(duration, '45');
    await fireEvent(duration, 'endEditing');

    expect(
      screen.getByRole('button', { name: `Lancer 45 s pour la série 1 de « ${WALL_SIT} »` }),
    ).toBeOnTheScreen();
  });

  it('sans réseau, la série chronométrée part en file, et le repos démarre quand même', async () => {
    await openSession({ ...defaultServer(), logSet: offline });
    await fireEvent.press(launch(1));

    await wait(33_000);

    expect(await screen.findByText('en attente d’envoi')).toBeOnTheScreen();
    expect([...queuedTrainingSets(wednesdayGym.id).keys()]).toEqual([`${WALL_SIT_ROW_ID}#1`]);
    expect(screen.getByTestId('session-rest')).toBeOnTheScreen();
  });

  it('une séance faite ou sautée n’a pas de minuteur', async () => {
    await openSession({ ...defaultServer(), session: { ...wednesdayGym, status: 'done' } });

    expect(screen.queryByRole('button', { name: /^Lancer / })).toBeNull();
  });
});

describe('sans réseau (#463)', () => {
  const ABSENT = 'Cette séance n’est pas sur le téléphone. Elle s’ouvrira avec le réseau.';

  /** Keeps `active` as the copy of the server of the tests' Réglages. */
  async function keepWeek(active: TrainingActiveProgramResponse): Promise<void> {
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    await weekCopy.keepWeek(weekCopy.startRead(), active);
    useSettingsStore.setState({ settings });
  }

  function band() {
    return screen.getByTestId('offline-band');
  }

  it('chaque lecture réussie de la séance garde la semaine sur le téléphone', async () => {
    await openSession();

    await waitFor(async () => {
      expect(await weekCopy.read()).toMatchObject({ active: activeProgram });
    });
  });

  it('chaque lecture réussie garde aussi la fiche et les dessins des exercices de la semaine (#463 B)', async () => {
    const folder = exerciseCopyDirectory();
    if (folder.exists) folder.delete();

    await openSession();

    let kept = await exerciseCopy.read(SQUAT_ID);
    for (let tries = 0; tries < 20 && kept === null; tries += 1) {
      await settle();
      kept = await exerciseCopy.read(SQUAT_ID);
    }
    expect(kept).toMatchObject({
      exercise: { id: SQUAT_ID },
      drawings: [drawing(100), drawing(100)],
    });
  });

  it('la séance s’affiche depuis la copie ; le bandeau compte les séries en attente', async () => {
    await keepWeek({
      ...activeProgram,
      sessions: activeProgram.sessions.map((one) =>
        one.id === wednesdayGym.id ? { ...one, setLogs: [squatSetDone(1, 8, 14)] } : one,
      ),
    });

    await openSession({ ...defaultServer(), down: true });

    expect(screen.getByText(SQUAT)).toBeOnTheScreen();
    // Les séries déjà faites viennent de la copie.
    expect(checkbox(SQUAT, 1)).toBeChecked();
    expect(band()).toHaveTextContent(/^Hors connexion$/);
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    expect(screen.queryByText(/n’a pas pu être relue/)).toBeNull();

    await fireEvent.press(checkbox(SQUAT, 2));
    await screen.findByText('en attente d’envoi');
    expect(band()).toHaveTextContent('Hors connexion · 1 série en attente');

    await fireEvent.press(checkbox(SQUAT, 3));
    await waitFor(() => {
      expect(band()).toHaveTextContent('Hors connexion · 2 séries en attente');
    });
  });

  it('le bandeau est fixé sous l’en-tête, hors de la liste qui défile', async () => {
    await keepWeek(activeProgram);
    await openSession({ ...defaultServer(), down: true });

    expect(band()).toBeOnTheScreen();
    expect(within(screen.getByTestId('session-content')).queryByTestId('offline-band')).toBeNull();
  });

  it('une séance absente de la copie le dit, puis s’ouvre au retour du réseau', async () => {
    const state: SessionServer = { ...defaultServer(), down: true };
    serve(fetchMock, BASE, (request) => answer(state, request));
    jest.setSystemTime(NOW);
    await renderRouter('./src/app', { initialUrl: SESSION_ROUTE });

    expect(await screen.findByText(ABSENT)).toBeOnTheScreen();
    expect(band()).toHaveTextContent(/^Hors connexion$/);
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();

    // Le réseau revient : la vérification de /health toutes les 15 s le voit.
    state.down = false;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });

    expect(await screen.findByTestId('session-content')).toBeOnTheScreen();
    expect(screen.queryByText(ABSENT)).toBeNull();
    expect(screen.queryByTestId('offline-band')).toBeNull();
  });

  it('une séance d’une autre semaine que celle de la copie n’est pas sur le téléphone', async () => {
    await keepWeek({ ...activeProgram, sessions: [mondayHomeOnly()] });

    serve(fetchMock, BASE, (request) => answer({ ...defaultServer(), down: true }, request));
    jest.setSystemTime(NOW);
    await renderRouter('./src/app', { initialUrl: SESSION_ROUTE });

    expect(await screen.findByText(ABSENT)).toBeOnTheScreen();
  });

  it('une séance affichée reste affichée quand le réseau tombe à la relecture', async () => {
    const state = defaultServer();
    await openSession(state);
    // La copie ne la connaît pas (une semaine relue sans elle) : l'écran garde ce qu'il montre.
    await keepWeek({ ...activeProgram, sessions: [mondayHomeOnly()] });

    state.down = true;
    await press(`${SQUAT}, ouvrir la fiche`);
    await screen.findByTestId('exercise-content');
    await act(() => {
      router.back();
    });

    await waitFor(() => {
      expect(band()).toBeOnTheScreen();
    });
    expect(screen.getByTestId('session-content')).toBeOnTheScreen();
    expect(screen.queryByText(ABSENT)).toBeNull();
    expect(screen.queryByText(/n’a pas pu être relue/)).toBeNull();
  });

  it('déjà hors connexion, la séance de la copie s’affiche tout de suite, sans attendre le serveur', async () => {
    await keepWeek(activeProgram);
    useConversationStore.setState({ connectivity: 'offline' });
    serve(fetchMock, BASE, (request) => answer({ ...defaultServer(), stalled: true }, request));
    jest.setSystemTime(NOW);
    await renderRouter('./src/app', { initialUrl: SESSION_ROUTE });

    expect(await screen.findByTestId('session-content')).toBeOnTheScreen();
    expect(screen.getByText(SQUAT)).toBeOnTheScreen();
    expect(band()).toHaveTextContent(/^Hors connexion$/);
  });
});

describe('hors connexion, la suite (#463 C)', () => {
  /** Keeps `active` as the copy of the server of the tests' Réglages. */
  async function keepWeek(active: TrainingActiveProgramResponse): Promise<void> {
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    await weekCopy.keepWeek(weekCopy.startRead(), active);
    useSettingsStore.setState({ settings });
  }

  /** A feeling given without the network, waiting in the queue. */
  async function queueFeeling(): Promise<void> {
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    serve(fetchMock, BASE, () => {
      throw new Error('coupé');
    });
    await sendTrainingFeedback({
      kind: 'training-feedback',
      sessionId: wednesdayGym.id,
      difficulty: 7,
      form: 'normal',
      note: null,
      pains: [],
      at: '2026-12-30T19:30:00.000Z',
    });
    useSettingsStore.setState({ settings });
  }

  async function wait(ms: number): Promise<void> {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  }

  it('le menu, sans réseau : Déplacer, Reporter et Sauter sont grisés, « Avec le réseau »', async () => {
    await keepWeek(activeProgram);
    await openSession({ ...defaultServer(), down: true });

    await press('Menu de la séance');

    const menu = within(screen.getByTestId('session-menu'));
    for (const name of [
      'Déplacer à un autre jour',
      'Reporter à la semaine prochaine',
      'Sauter cette séance',
    ]) {
      expect(menu.getByRole('button', { name })).toBeDisabled();
    }
    expect(menu.getAllByText('Avec le réseau')).toHaveLength(3);
    expect(menu.queryByTestId('session-move-confirm')).toBeNull();
    // « Remplacer un exercice » écrit à Murphy : la demande attend comme un message (#463 D).
    expect(menu.getByRole('button', { name: 'Remplacer un exercice' })).toBeEnabled();
    expect(menu.getByText('Ta demande partira au retour du réseau')).toBeOnTheScreen();
  });

  it('sans réseau, « Remplacer » garde la demande pour Murphy, ferme le menu et le dit', async () => {
    const create = jest.spyOn(useConversationStore.getState(), 'create').mockClear();
    const folder = new Directory(Paths.document, 'chat-waiting');
    if (folder.exists) folder.delete();
    await keepWeek(activeProgram);
    await openSession({ ...defaultServer(), down: true });
    await press('Menu de la séance');

    await press('Remplacer un exercice');
    await press(`Remplacer « ${SQUAT} »`);

    await waitFor(() => {
      expect(screen.queryByTestId('session-menu')).toBeNull();
    });
    expect(screen).toHavePathname(`/sessions/${wednesdayGym.id}`);
    expect(create).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith('Ta demande partira au retour du réseau.', {
      queue: true,
    });
    await expect(chatOutbox.list(NEW_DISCUSSIONS)).resolves.toMatchObject([
      {
        text: `Dans ma séance « Salle · bas du corps et genou » du mercredi 30 décembre, propose-moi une variante pour « ${SQUAT} ».`,
      },
    ]);
  });

  it('un ressenti en attente : « Séance faite. », et le bandeau le dit', async () => {
    await keepWeek(activeProgram);
    await queueFeeling();

    await openSession({ ...defaultServer(), down: true });

    expect(screen.getByText('Séance faite.')).toBeOnTheScreen();
    expect(screen.getByTestId('offline-band')).toHaveTextContent(
      'Hors connexion · séance et ressenti en attente',
    );
    expect(screen.queryByRole('button', { name: 'Terminer la séance' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mon ressenti' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Menu de la séance' })).toBeNull();
    expect(checkbox(SQUAT, 1)).toBeDisabled();
  });

  it('un ressenti refusé au rejeu le dit, et la séance se termine de nouveau', async () => {
    await queueFeeling();
    await openSession({
      ...defaultServer(),
      feedback: () => envelope(409, 'conflict', 'Cette séance est sautée : elle ne se note pas.'),
    });

    await wait(30_000);

    expect(
      await screen.findByText(
        'Ressenti non enregistré : Cette séance est sautée : elle ne se note pas.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Terminer la séance' })).toBeOnTheScreen();
  });

  it('un ressenti refusé pendant que la séance est fermée est dit à sa réouverture', async () => {
    await queueFeeling();
    // Le rejeu se fait sans l'écran : au premier plan, depuis une autre page.
    const state: SessionServer = {
      ...defaultServer(),
      feedback: () => envelope(409, 'conflict', 'Cette séance est sautée : elle ne se note pas.'),
    };
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    serve(fetchMock, BASE, (request) => answer(state, request));
    await syncAppReminders();
    useSettingsStore.setState({ settings });

    await openSession(defaultServer());

    expect(
      await screen.findByText(
        'Ressenti non enregistré : Cette séance est sautée : elle ne se note pas.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Terminer la séance' })).toBeOnTheScreen();
  });

  it('au retour du réseau, le bandeau dit « Envoi de 1 série… », puis disparaît', async () => {
    const state: SessionServer = { ...defaultServer(), logSet: offline };
    await openSession(state);
    await fireEvent.press(checkbox(SQUAT, 1));
    await screen.findByText('en attente d’envoi');
    const later = deferred();
    state.logSet = later.answer;

    await wait(30_000);

    expect(screen.getByTestId('sending-band')).toHaveTextContent('Envoi de 1 série…');
    later.give(json(squatSetDone(1, 10, 16)));
    await waitFor(() => {
      expect(screen.queryByTestId('sending-band')).toBeNull();
    });
    expect(screen.queryByText('en attente d’envoi')).toBeNull();
  });

  it('une série en attente part aussi quand la séance n’est plus à l’écran', async () => {
    const state: SessionServer = { ...defaultServer(), logSet: offline };
    const requests = await openSession(state);
    await fireEvent.press(checkbox(SQUAT, 1));
    await screen.findByText('en attente d’envoi');
    await act(() => {
      router.replace('/training');
    });
    state.logSet = keptSet;

    await wait(30_000);

    await waitFor(() => {
      expect(posts(requests, '/sets')).toHaveLength(2);
    });
    expect(queuedTrainingSets(wednesdayGym.id).size).toBe(0);
  });

  it('une série envoyée entre dans la copie : sans réseau, elle reste cochée', async () => {
    /** The sets of the Wednesday the copy holds, once its writes are done. */
    async function keptSets(): Promise<unknown[]> {
      let sets: unknown[] = [];
      for (let tries = 0; tries < 20 && sets.length === 0; tries += 1) {
        await settle();
        const kept = await weekCopy.read();
        sets = kept?.active.sessions.find((one) => one.id === wednesdayGym.id)?.setLogs ?? [];
      }
      return sets;
    }
    await openSession();
    await settle();

    await fireEvent.press(checkbox(SQUAT, 1));
    await settle();

    expect(await keptSets()).toEqual([
      expect.objectContaining({ sessionExerciseId: SQUAT_ROW_ID, setNumber: 1 }),
    ]);
  });
});

/** The week holding only its Monday: the Wednesday of the tests is not in it. */
function mondayHomeOnly(): TrainingSessionDetail {
  const monday = activeProgram.sessions[0];
  if (monday === undefined) throw new Error('semaine de test vide');
  return monday;
}
