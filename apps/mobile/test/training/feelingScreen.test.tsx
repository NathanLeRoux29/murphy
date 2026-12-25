import type { TrainingSessionDetail } from '@murphy/shared';
import { File, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import {
  AccessibilityInfo,
  AppState,
  DeviceEventEmitter,
  ScrollView,
  type ScrollViewInstance,
} from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { queuedTrainingFeedback } from '../../src/reminders/app';
import { weekCopy } from '../../src/training/weekCopy';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { spacing } from '../../src/theme';
import { expoNotificationsMemory, resetExpoNotifications } from '../expoNotificationsStandIn';
import { CONVERSATION_ID, envelope, json, serve, type Request } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';
import {
  BACK_ID,
  KNEE_ID,
  activeProgram,
  back,
  knee,
  resolvedPain,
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

// The ScrollView of React Native's Jest preset is a class whose methods are mocks, shared by
// every instance.
const scrollTo = jest.mocked(
  (ScrollView as unknown as { prototype: Pick<ScrollViewInstance, 'scrollTo'> }).prototype.scrollTo,
);

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;
const SESSION_PATH = `/training/sessions/${wednesdayGym.id}`;
const KNEE = 'Genou droit, sous la rotule';

type Answer = (request: Request) => Response | Promise<Response>;

/** What the fake server holds; each test changes what it needs. */
interface FeelingServer {
  session: TrainingSessionDetail;
  /** The answer to a read of the session; by default, `session`. */
  readSession?: Answer;
  /** The answer to the feeling sent; by default, the session done with it. */
  feedback?: Answer;
  /** The answer to the conversation of the turn; by default, the week's. */
  turnConversation?: Answer;
  /** No network (#463): every request of the training, and /health, fails before the server. */
  down?: boolean;
}

function keptFeeling(state: FeelingServer): Answer {
  return (request) => {
    const body = request.body as {
      difficulty: number;
      form: 'tired' | 'normal' | 'fresh';
      note: string | null;
      pains: { painId: string; value: number }[];
    };
    state.session = {
      ...state.session,
      status: 'done',
      feedback: {
        sessionId: state.session.id,
        difficulty: body.difficulty,
        form: body.form,
        note: body.note,
        at: '2026-12-30T19:30:00.000Z',
      },
      painsDuring: body.pains,
    };
    return json(state.session);
  };
}

function answer(state: FeelingServer, request: Request): Response | Promise<Response> {
  const { method, path } = request;
  if (state.down === true && (path.startsWith('/training/') || path === '/health')) {
    throw new Error('coupé');
  }
  if (path === '/health') return json({ status: 'ok', model: 'glm-5' });
  if (path === '/training/profile') return json({ profile: null });
  if (path === '/training/program') return json(activeProgram);
  if (path === '/training/pains') return json({ pains: [knee, back, resolvedPain] });
  if (path === SESSION_PATH && method === 'GET') {
    return state.readSession?.(request) ?? json(state.session);
  }
  if (path === `${SESSION_PATH}/feedback`) return (state.feedback ?? keptFeeling(state))(request);
  if (path === '/training/conversation') {
    return (
      state.turnConversation?.(request) ?? json({ conversationId: CONVERSATION_ID, weekNumber: 3 })
    );
  }
  if (path === '/conversations') return json({ conversations: [] });
  if (path.endsWith('/messages')) return json({ messages: [] });
  throw new Error(`Requête inattendue : ${method} ${path}`);
}

const startTurn = jest.fn<Promise<boolean>, [string, unknown]>(() => Promise.resolve(true));
const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetExpoNotifications();
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  announce.mockClear();
  startTurn.mockClear();
  useSettingsStore.setState({ settings: undefined });
  jest.spyOn(useMessageStore.getState(), 'startTurn').mockImplementation(startTurn);
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(async () => {
  jest.restoreAllMocks();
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

/** Lays an element out at a height of its parent, as the phone would. */
async function layOut(testID: string, y: number, height: number): Promise<void> {
  await fireEvent(screen.getByTestId(testID), 'layout', {
    nativeEvent: { layout: { x: 0, y, width: 400, height } },
    persist: () => undefined,
  });
}

/** Lays the screen out over an 800 px display, then opens a keyboard over its bottom part. */
async function showKeyboard(keyboardHeight: number): Promise<void> {
  await layOut('feeling-screen', 0, 800);
  await emitKeyboard('Show', 800 - keyboardHeight, keyboardHeight);
}

async function openFeeling(state: FeelingServer = { session: wednesdayGym }): Promise<Request[]> {
  const requests = serve(fetchMock, BASE, (request) => answer(state, request));
  await renderRouter('./src/app', { initialUrl: `/feeling/${state.session.id}` });
  await screen.findByTestId('feeling-content');
  return requests;
}

function posts(requests: readonly Request[], path: string): unknown[] {
  return requests
    .filter((request) => request.method === 'POST' && request.path === path)
    .map((request) => request.body);
}

function radio(name: string) {
  return screen.getByRole('radio', { name });
}

async function choose(name: string): Promise<void> {
  await fireEvent.press(radio(name));
}

async function press(name: string): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

/** The notifications of the next morning the screen scheduled (#335). */
function mornings(): { title: unknown; data: unknown }[] {
  return [...expoNotificationsMemory.scheduled.values()]
    .map((request) => request.content as { title: unknown; data: { murphy?: unknown } })
    .filter((content) => content.data.murphy === 'training-morning')
    .map((content) => ({ title: content.title, data: content.data }));
}

function announced(): unknown[] {
  return announce.mock.calls.map((call) => call[0]);
}

describe('écran « C’était comment ? »', () => {
  it('demande la difficulté, la forme et la douleur de chaque douleur suivie', async () => {
    await openFeeling();

    expect(screen.getByRole('header', { name: 'C’était comment ?' })).toBeOnTheScreen();
    expect(screen.getAllByRole('radio', { name: /^Difficulté \d+ sur 10$/ })).toHaveLength(10);
    expect(radio('Difficulté 7 sur 10')).not.toBeChecked();
    expect(screen.getByText('très facile')).toBeOnTheScreen();
    expect(screen.getByText('maximale')).toBeOnTheScreen();
    expect(radio('Normale')).toBeChecked();
    expect(radio('Fatigué')).not.toBeChecked();
    expect(radio('En forme')).not.toBeChecked();
    expect(screen.getByText(`${KNEE}, pendant la séance`)).toBeOnTheScreen();
    expect(screen.getByText('Bas du dos, pendant la séance')).toBeOnTheScreen();
    expect(
      screen.getAllByRole('radio', { name: new RegExp(`^${KNEE} : \\d+ sur 10$`) }),
    ).toHaveLength(11);
    // A pain resolved is no longer asked.
    expect(screen.queryByText('Épaule gauche, pendant la séance')).toBeNull();
    expect(screen.getByLabelText('Autre chose à dire ? (facultatif)')).toBeOnTheScreen();
  });

  it('« Enregistrer » envoie le ressenti, puis ouvre la discussion où Murphy réagit', async () => {
    const requests = await openFeeling();

    await choose('Difficulté 7 sur 10');
    await choose('En forme');
    await choose(`${KNEE} : 2 sur 10`);
    await fireEvent.changeText(
      screen.getByLabelText('Autre chose à dire ? (facultatif)'),
      ' squats faciles ',
    );
    expect(radio('Difficulté 7 sur 10')).toBeChecked();
    expect(radio('En forme')).toBeChecked();
    expect(radio('Normale')).not.toBeChecked();
    await press('Enregistrer');

    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(posts(requests, `${SESSION_PATH}/feedback`)).toEqual([
      {
        difficulty: 7,
        form: 'fresh',
        note: 'squats faciles',
        // The back, left alone, is not noted.
        pains: [{ painId: KNEE_ID, value: 2 }],
        // When it was given: a feeling queued offline keeps its hour (#463).
        at: expect.any(String) as unknown,
      },
    ]);
    const turn = { reason: 'session-done', sessionId: wednesdayGym.id };
    expect(posts(requests, '/training/conversation')).toEqual([turn]);
    expect(startTurn).toHaveBeenCalledWith(CONVERSATION_ID, turn);
  });

  it('le serveur a pris le ressenti : la notification du lendemain matin des douleurs notées est programmée (#335, #435)', async () => {
    await openFeeling();

    await choose('Difficulté 6 sur 10');
    await choose(`${KNEE} : 3 sur 10`);
    await press('Enregistrer');
    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();

    expect(mornings()).toEqual([
      {
        title: `${KNEE} : ce matin ?`,
        data: { murphy: 'training-morning', painIds: [KNEE_ID], sessionId: wednesdayGym.id },
      },
    ]);
  });

  it('sans douleur notée, aucune notification du lendemain', async () => {
    await openFeeling();

    await choose('Difficulté 6 sur 10');
    await press('Enregistrer');
    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();

    expect(mornings()).toEqual([]);
  });

  it('un ressenti refusé, ou resté sans réponse et mis en file (#463), ne programme rien pour le lendemain', async () => {
    await openFeeling({
      session: wednesdayGym,
      feedback: () => envelope(409, 'conflict', 'Cette séance est sautée : elle ne se note pas.'),
    });
    await choose('Difficulté 5 sur 10');
    await choose(`${KNEE} : 3 sur 10`);
    await press('Enregistrer');
    expect(await screen.findByText(/^Ressenti non enregistré : /)).toBeOnTheScreen();
    expect(mornings()).toEqual([]);

    await openFeeling({
      session: wednesdayGym,
      feedback: () => {
        throw new Error('coupé');
      },
    });
    await choose('Difficulté 5 sur 10');
    await choose(`${KNEE} : 3 sur 10`);
    await press('Enregistrer');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(queuedTrainingFeedback(wednesdayGym.id)).not.toBeNull();
    expect(mornings()).toEqual([]);
  });

  it('au-delà de 5/10, la douleur est signalée en orange, sans rien bloquer', async () => {
    await openFeeling();
    const warning = 'Au-delà de 5/10 pendant l’effort : Murphy en tiendra compte pour la suite.';

    await choose('Bas du dos : 5 sur 10');
    expect(screen.queryByText(warning)).toBeNull();

    await choose('Bas du dos : 6 sur 10');
    expect(screen.getByText(warning)).toHaveStyle({ color: '#F59E0B' });
    expect(radio('Bas du dos : 6 sur 10')).toBeChecked();
    expect(radio('Bas du dos : 5 sur 10')).not.toBeChecked();
  });

  it('sans difficulté, demande de la choisir et n’envoie rien', async () => {
    const requests = await openFeeling();

    await press('Enregistrer');

    expect(screen.getByText('Choisis la difficulté de la séance.')).toBeOnTheScreen();
    expect(announced()).toContain('Choisis la difficulté de la séance.');
    expect(posts(requests, `${SESSION_PATH}/feedback`)).toEqual([]);
  });

  it('un refus du serveur est dit, et Murphy n’est pas lancé', async () => {
    const requests = await openFeeling({
      session: wednesdayGym,
      feedback: () => envelope(409, 'conflict', 'Cette séance est sautée : elle ne se note pas.'),
    });

    await choose('Difficulté 5 sur 10');
    await press('Enregistrer');

    expect(
      await screen.findByText(
        'Ressenti non enregistré : Cette séance est sautée : elle ne se note pas.',
      ),
    ).toBeOnTheScreen();
    expect(posts(requests, '/training/conversation')).toEqual([]);
    expect(startTurn).not.toHaveBeenCalled();
    expect(screen.getByTestId('feeling-content')).toBeOnTheScreen();
  });

  it('Murphy injoignable : le ressenti reste enregistré, « Enregistrer » réessaie', async () => {
    let calls = 0;
    const requests = await openFeeling({
      session: wednesdayGym,
      turnConversation: () => {
        calls += 1;
        if (calls === 1) throw new Error('coupé');
        return json({ conversationId: CONVERSATION_ID, weekNumber: 3 });
      },
    });

    await choose('Difficulté 6 sur 10');
    await press('Enregistrer');

    expect(
      await screen.findByText(/^Ressenti enregistré, mais Murphy n’a pas pu être lancé : /),
    ).toBeOnTheScreen();
    expect(startTurn).not.toHaveBeenCalled();

    await press('Enregistrer');
    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();
    expect(posts(requests, '/training/conversation')).toHaveLength(2);
    // The second try sends the feeling again: the server takes it as a correction.
    expect(posts(requests, `${SESSION_PATH}/feedback`)).toHaveLength(2);
  });

  it('la discussion remplace « C’était comment ? » : « Retour » ramène à la séance, pas au formulaire', async () => {
    const state: FeelingServer = { session: wednesdayGym };
    serve(fetchMock, BASE, (request) => answer(state, request));
    await renderRouter('./src/app', { initialUrl: `/sessions/${wednesdayGym.id}` });
    await screen.findByTestId('session-content');
    await press('Terminer la séance');
    await screen.findByTestId('feeling-content');

    await choose('Difficulté 6 sur 10');
    await press('Enregistrer');
    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();

    await act(async () => {
      router.back();
      await Promise.resolve();
    });
    expect(screen).toHavePathname(`/sessions/${wednesdayGym.id}`);
    expect(await screen.findByTestId('session-content')).toBeOnTheScreen();
  });

  it('reprend le ressenti déjà donné', async () => {
    await openFeeling({
      session: {
        ...wednesdayGym,
        status: 'done',
        feedback: {
          sessionId: wednesdayGym.id,
          difficulty: 8,
          form: 'tired',
          note: 'Dur',
          at: '2026-12-30T19:30:00.000Z',
        },
        painsDuring: [{ painId: BACK_ID, value: 3 }],
      },
    });

    expect(radio('Difficulté 8 sur 10')).toBeChecked();
    expect(radio('Fatigué')).toBeChecked();
    expect(radio('Bas du dos : 3 sur 10')).toBeChecked();
    expect(screen.getByLabelText('Autre chose à dire ? (facultatif)')).toHaveDisplayValue('Dur');
  });

  it('une lecture qui échoue est dite, avec « Réessayer »', async () => {
    let reads = 0;
    await (async () => {
      const state: FeelingServer = {
        session: wednesdayGym,
        readSession: () => {
          reads += 1;
          if (reads === 1) return envelope(500, 'internal', 'Le serveur a eu un problème.');
          return json(wednesdayGym);
        },
      };
      serve(fetchMock, BASE, (request) => answer(state, request));
      await renderRouter('./src/app', { initialUrl: `/feeling/${wednesdayGym.id}` });
    })();

    expect(await screen.findByText('Le serveur a eu un problème.')).toBeOnTheScreen();
    await press('Réessayer');
    await settle();
    expect(await screen.findByTestId('feeling-content')).toBeOnTheScreen();
  });
  it('le clavier ouvert, l’écran s’arrête au-dessus de lui (KeyboardAvoidingView en « padding ») (#408)', async () => {
    await openFeeling();

    await showKeyboard(300);

    // En « padding », la marge basse de l'écran vaut la part de l'écran couverte par le clavier.
    expect(screen.getByTestId('feeling-screen')).toHaveStyle({ paddingBottom: 300 });
  });

  it('retire la marge de la barre de gestes tant que le clavier est ouvert (#408)', async () => {
    await openFeeling();
    expect(screen.getByTestId('feeling-content')).toHaveProp(
      'contentContainerStyle',
      expect.arrayContaining([{ paddingBottom: INSETS.bottom + spacing[4] }]),
    );

    await showKeyboard(300);

    // Le clavier couvre déjà la barre de gestes.
    expect(screen.getByTestId('feeling-content')).toHaveProp(
      'contentContainerStyle',
      expect.arrayContaining([{ paddingBottom: spacing[4] }]),
    );
  });

  it('le champ du ressenti touché, l’écran défile jusqu’à lui au-dessus du clavier (#408)', async () => {
    await openFeeling();
    await layOut('feeling-note-row', 900, 48);
    scrollTo.mockClear();

    await fireEvent(screen.getByLabelText('Autre chose à dire ? (facultatif)'), 'focus');
    await showKeyboard(300);

    // Le champ en haut de la zone qui défile, un peu d'air au-dessus de lui.
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 900 - spacing[4], animated: true });

    // La zone rétrécie au-dessus du clavier, le champ y est ramené encore.
    scrollTo.mockClear();
    await layOut('feeling-content', 0, 400);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 900 - spacing[4], animated: true });
  });

  it('le champ quitté, plus rien ne défile tout seul (#408)', async () => {
    await openFeeling();
    await layOut('feeling-note-row', 900, 48);
    const note = screen.getByLabelText('Autre chose à dire ? (facultatif)');
    await fireEvent(note, 'focus');
    await fireEvent(note, 'blur');
    scrollTo.mockClear();

    await showKeyboard(300);
    await layOut('feeling-content', 0, 400);

    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('sans réseau (#463)', () => {
  const ABSENT = 'Cette séance n’est pas sur le téléphone. Elle s’ouvrira avec le réseau.';

  /** Keeps the week and the pains as the copy of the server of the tests' Réglages. */
  async function keepWeek(): Promise<void> {
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    await weekCopy.keepWeek(weekCopy.startRead(), activeProgram, null, [knee, back, resolvedPain]);
    useSettingsStore.setState({ settings });
  }

  /** From the session read from the copy, « Terminer la séance », then the feeling given. */
  async function finishOffline(state: FeelingServer): Promise<Request[]> {
    const requests = serve(fetchMock, BASE, (request) => answer(state, request));
    await renderRouter('./src/app', { initialUrl: `/sessions/${wednesdayGym.id}` });
    await screen.findByTestId('session-content');
    await press('Terminer la séance');
    await screen.findByTestId('feeling-content');
    await choose('Difficulté 7 sur 10');
    await choose(`${KNEE} : 3 sur 10`);
    await press('Enregistrer');
    return requests;
  }

  beforeEach(() => {
    const copy = new File(Paths.document, 'training-week.json');
    if (copy.exists) copy.delete();
  });

  it('le ressenti se donne depuis la copie, attend dans la file, et la séance passe à « Séance faite. »', async () => {
    await keepWeek();
    const state: FeelingServer = { session: wednesdayGym, down: true };
    const requests = serve(fetchMock, BASE, (request) => answer(state, request));
    await renderRouter('./src/app', { initialUrl: `/sessions/${wednesdayGym.id}` });
    await screen.findByTestId('session-content');
    await press('Terminer la séance');
    await screen.findByTestId('feeling-content');

    // Les douleurs suivies viennent de la copie ; le bandeau le dit.
    expect(screen.getByText(`${KNEE}, pendant la séance`)).toBeOnTheScreen();
    expect(screen.getByTestId('offline-band')).toHaveTextContent(/^Hors connexion$/);
    await choose('Difficulté 7 sur 10');
    await choose(`${KNEE} : 3 sur 10`);
    await press('Enregistrer');

    expect(await screen.findByText('Séance faite.')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/sessions/${wednesdayGym.id}`);
    expect(screen.getByTestId('offline-band')).toHaveTextContent(
      'Hors connexion · séance et ressenti en attente',
    );
    expect(queuedTrainingFeedback(wednesdayGym.id)).toMatchObject({
      difficulty: 7,
      form: 'normal',
      pains: [{ painId: KNEE_ID, value: 3 }],
      // Les noms des douleurs notées partent avec : la note du lendemain les citera (#463).
      zones: { [KNEE_ID]: KNEE },
      at: expect.any(String) as unknown,
    });
    expect(posts(requests, '/training/conversation')).toEqual([]);
    expect(startTurn).not.toHaveBeenCalled();
    expect(mornings()).toEqual([]);
  });

  it('au retour du réseau, le ressenti part avec son heure, puis la note du lendemain et Murphy suivent', async () => {
    // L'appli au premier plan : Murphy peut ouvrir la discussion.
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
    await keepWeek();
    const state: FeelingServer = { session: wednesdayGym, down: true };
    const requests = await finishOffline(state);
    await screen.findByText('Séance faite.');
    const given = queuedTrainingFeedback(wednesdayGym.id)?.at;

    state.down = false;
    // La vérification de /health toutes les 15 s voit le serveur revenu : la file part.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });

    expect(await screen.findByTestId('chat-screen')).toBeOnTheScreen();
    // Le premier essai, sans réseau, n'a pas atteint le serveur ; le second part avec l'heure
    // où le ressenti a été donné.
    expect(posts(requests, `${SESSION_PATH}/feedback`).at(-1)).toMatchObject({
      difficulty: 7,
      at: given,
    });
    expect(queuedTrainingFeedback(wednesdayGym.id)).toBeNull();
    expect(mornings()).toHaveLength(1);
    const turn = { reason: 'session-done', sessionId: wednesdayGym.id };
    expect(startTurn).toHaveBeenCalledWith(CONVERSATION_ID, turn);
  });

  it('une séance absente de la copie le dit', async () => {
    const state: FeelingServer = { session: wednesdayGym, down: true };
    serve(fetchMock, BASE, (request) => answer(state, request));
    await renderRouter('./src/app', { initialUrl: `/feeling/${wednesdayGym.id}` });

    expect(await screen.findByText(ABSENT)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });
});
