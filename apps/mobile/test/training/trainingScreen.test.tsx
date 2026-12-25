import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import type {
  TrainingActiveProgramResponse,
  TrainingPain,
  TrainingPainHistoryResponse,
} from '@murphy/shared';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useOfflineBandStore } from '../../src/state/offlineBand';
import { weekCopy, weekCopyFile } from '../../src/training/weekCopy';
import { useMessageStore } from '../../src/state/messages';
import { colors, fontFamily, MIN_TOUCH, spacing, trainingColors } from '../../src/theme';
import { CONVERSATION_ID, conversation, envelope, json, serve } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';
import { drawing, squat, svgResponse } from '../exerciseFixtures';
import {
  BACK_ID,
  BENCH_ID,
  KNEE_ID,
  activeProgram,
  back,
  backHistory,
  fridayIntervals,
  history,
  knee,
  kneeHistory,
  noProgram,
  profile,
  program,
  progress,
  resolvedPain,
  wednesdayGym,
} from '../trainingFixtures';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Un téléphone avec une barre d'état et une barre de gestes : les marges doivent être appliquées.
const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;

/**
 * Saturday 2 January 2027, 12:00 on the phone (Pacific/Kiritimati, UTC+14), while the server is on
 * Wednesday 30 December (`activeProgram.today`): the page follows the server's day.
 */
const PHONE_NOW = new Date('2027-01-01T22:00:00Z');

/** What the fake server holds; each test changes what it needs. */
interface TrainingServer {
  program: TrainingActiveProgramResponse | Response;
  profile: typeof profile | null | Response;
  pains: TrainingPain[] | Response;
  /** The histories of the pains, by id. */
  painHistories: Record<string, TrainingPainHistoryResponse | Response>;
  history: typeof history | Response;
  progress: typeof progress | Response;
  createPain?: Response;
  /** The answer to `/health`, the check of the return of the network; by default, none. */
  health?: Response;
}

function defaultServer(): TrainingServer {
  return {
    program: activeProgram,
    profile,
    pains: [knee, back, resolvedPain],
    painHistories: { [KNEE_ID]: kneeHistory, [BACK_ID]: backHistory },
    history,
    progress,
  };
}

const OFFLINE = new Response(null, { status: 599 });

/** An error answer of the server: it was reached. */
const SERVER_ERROR = envelope(500, 'internal', 'Le serveur a eu un souci.');

/** The answer of the fake server to a request, `undefined` for one it does not know. */
function answer(state: TrainingServer, method: string, path: string): Response | undefined {
  const asResponse = (value: unknown) => (value instanceof Response ? value : json(value));
  if (path === '/health') return state.health;
  if (path === '/training/program') return asResponse(state.program);
  if (path === '/training/profile') {
    return state.profile instanceof Response ? state.profile : json({ profile: state.profile });
  }
  if (path === '/training/pains' && method === 'POST') {
    return state.createPain ?? json({ ...knee, id: 'a1b2c3d4-0000-4000-8000-0000000000a9' }, 201);
  }
  if (path === '/training/pains') {
    return state.pains instanceof Response ? state.pains : json({ pains: state.pains });
  }
  const painHistory = /^\/training\/pains\/([^/]+)\/history$/.exec(path)?.[1];
  if (painHistory !== undefined) {
    const found = state.painHistories[painHistory];
    return found === undefined ? undefined : asResponse(found);
  }
  if (path === '/training/history') return asResponse(state.history);
  // The session opened from the week: as the week holds it.
  const sessionPath = /^\/training\/sessions\/([^/]+)$/.exec(path)?.[1];
  const opened =
    sessionPath === undefined
      ? undefined
      : activeProgram.sessions.find((one) => one.id === sessionPath);
  if (opened !== undefined) return json(opened);
  if (path === '/training/progress') return asResponse(state.progress);
  // The sheet of an exercise opened from the history: its entry and its drawings.
  const exercise = /^\/exercises\/([^/]+)$/.exec(path)?.[1];
  if (exercise !== undefined) return json(squat({ id: exercise }));
  if (/^\/exercises\/[^/]+\/images\/[01]$/.test(path)) return svgResponse(drawing(100));
  if (path === '/conversations') return json({ conversations: [] });
  if (path.endsWith('/messages')) return json({ messages: [] });
  if (path === '/lists') return json({ lists: [] });
  return undefined;
}

/** Opens the page on this fake server; the requests it received come back. */
async function openScreen(
  state: TrainingServer = defaultServer(),
  awaitTestId = 'training-content',
): Promise<ReturnType<typeof serve>> {
  const requests = serve(fetchMock, BASE, (request) => {
    const response = answer(state, request.method, request.path);
    if (response === OFFLINE) throw new Error('coupé');
    if (response === undefined) throw new Error(`Requête inattendue : ${request.path}`);
    return response.clone();
  });
  jest.setSystemTime(PHONE_NOW);
  await renderRouter('./src/app', { initialUrl: '/training' });
  await screen.findByTestId(awaitTestId);
  return requests;
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

/** `#RRGGBB` as react-native-svg hands a stop to the native view: an opaque ARGB int32. */
function argb(hex: string): number {
  return 0xff_00_00_00 | Number.parseInt(hex.slice(1), 16);
}

/** The stops of the one gradient drawn on the screen, as the native view receives them. */
function gradientStops(): unknown {
  interface HostNode {
    type: string;
    props: Record<string, unknown>;
    children: (HostNode | string)[] | null;
  }
  const found: HostNode[] = [];
  const visit = (node: HostNode | string): void => {
    if (typeof node === 'string') return;
    if (node.type === 'RNSVGLinearGradient') found.push(node);
    node.children?.forEach(visit);
  };
  [(screen.toJSON() as HostNode | HostNode[] | null) ?? []].flat().forEach(visit);
  expect(found).toHaveLength(1);
  return found[0]?.props['gradient'];
}

/** The item `index` of a list the test expects to hold it. */
function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Aucun élément ${String(index)}`);
  return item;
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function openTab(name: 'Semaine' | 'Historique' | 'Profil'): Promise<void> {
  await fireEvent.press(screen.getByRole('tab', { name }));
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  useConversationStore.setState({ connectivity: 'online' });
  useOfflineBandStore.setState({ screens: 0 });
  const copy = weekCopyFile();
  if (copy.exists) copy.delete();
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('page Entraînement', () => {
  it('s’intitule « Entraînement » dans son en-tête dessiné, sous la barre d’état', async () => {
    await openScreen();

    expect(screen.getByTestId('training-title')).toHaveTextContent('Entraînement');
    expect(flatStyle(screen.getByTestId('training-title'))).toMatchObject({
      fontSize: 20,
      fontFamily: fontFamily.bold,
    });
    expect(screen.getByTestId('training-header')).toHaveStyle({
      paddingTop: INSETS.top + spacing[2],
    });
    expect(screen.getByLabelText('Ouvrir le menu')).toBeOnTheScreen();
  });

  it('lit le programme et le profil à l’ouverture', async () => {
    const requests = await openScreen();

    const paths = requests.map((request) => request.path);
    expect(paths).toContain('/training/program');
    expect(paths).toContain('/training/profile');
  });

  it('dit « Chargement… » tant que le serveur n’a pas répondu', async () => {
    serve(fetchMock, BASE, () => new Promise<Response>(() => undefined));
    await renderRouter('./src/app', { initialUrl: '/training' });

    expect(await screen.findByText('Chargement…')).toBeOnTheScreen();
  });

  it('dit l’échec de la lecture, et « Réessayer » relit la page', async () => {
    const state: TrainingServer = { ...defaultServer(), program: OFFLINE };
    await openScreen(state, 'training-failed');

    expect(screen.getByTestId('training-failed')).toHaveTextContent(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
    expect(screen.queryByRole('tab', { name: 'Semaine' })).toBeNull();

    state.program = activeProgram;
    await press('Réessayer');

    expect(await screen.findByTestId('training-content')).toBeOnTheScreen();
  });

  it('un profil illisible laisse la semaine et l’historique, et le Profil le dit', async () => {
    const state: TrainingServer = { ...defaultServer(), profile: OFFLINE };
    await openScreen(state);

    // La semaine reste, sans la ligne du bilan qui vient du profil.
    expect(nth(screen.getAllByTestId('training-day'), 6).props['accessibilityLabel']).toBe(
      'dimanche 3, Repos',
    );
    await openTab('Historique');
    expect(await screen.findByTestId('training-history')).toBeOnTheScreen();

    await openTab('Profil');
    await screen.findByTestId('training-profile');
    expect(screen.getByTestId('training-profile-failed')).toHaveTextContent('Profil indisponible.');
    expect(screen.getAllByTestId('training-pain')).toHaveLength(2);
    expect(screen.queryByText('Matériel')).toBeNull();

    state.profile = profile;
    await press('Réessayer');

    expect(await screen.findByText('Matériel')).toBeOnTheScreen();
    expect(screen.queryByTestId('training-profile-failed')).toBeNull();
  });

  it('donne au bouton « Réessayer » une zone tactile d’au moins 44 px', async () => {
    await openScreen({ ...defaultServer(), program: OFFLINE }, 'training-failed');

    expect(flatStyle(screen.getByRole('button', { name: 'Réessayer' }))).toMatchObject({
      minHeight: MIN_TOUCH,
    });
  });
});

describe('état vide', () => {
  it('sans programme, propose « Construire mon programme avec Murphy », sans onglets', async () => {
    await openScreen({ ...defaultServer(), program: noProgram }, 'training-empty');

    expect(
      screen.getByRole('button', { name: 'Construire mon programme avec Murphy' }),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('tab', { name: 'Semaine' })).toBeNull();
  });

  it('le bouton ouvre une discussion avec une première phrase toute prête', async () => {
    const create = jest
      .spyOn(useConversationStore.getState(), 'create')
      .mockClear()
      .mockResolvedValue({ ok: true, value: conversation(CONVERSATION_ID, null) });
    const sendFirst = jest
      .spyOn(useMessageStore.getState(), 'sendFirst')
      .mockClear()
      .mockReturnValue(true);
    await openScreen({ ...defaultServer(), program: noProgram }, 'training-empty');

    await press('Construire mon programme avec Murphy');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(sendFirst).toHaveBeenCalledWith(
      CONVERSATION_ID,
      'Aide-moi à construire mon programme d’entraînement.',
    );
  });

  it('dit l’échec de la création de la discussion, et reste sur la page', async () => {
    // Le store recopie ses méthodes à chaque changement : un espion d'un test précédent peut y
    // rester, ses appels sont remis à zéro.
    jest
      .spyOn(useConversationStore.getState(), 'create')
      .mockClear()
      .mockResolvedValue({
        ok: false,
        failure: { kind: 'offline' },
        message: 'Murphy fait dodo : impossible de joindre le serveur.',
      });
    const sendFirst = jest
      .spyOn(useMessageStore.getState(), 'sendFirst')
      .mockClear()
      .mockReturnValue(true);
    await openScreen({ ...defaultServer(), program: noProgram }, 'training-empty');

    await press('Construire mon programme avec Murphy');

    expect(await screen.findByTestId('training-start-failed')).toHaveTextContent(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
    expect(sendFirst).not.toHaveBeenCalled();
    expect(screen).toHavePathname('/training');
  });

  it('quitter la page pendant la création n’y ramène pas et n’envoie rien', async () => {
    let created:
      ((value: { ok: true; value: ReturnType<typeof conversation> }) => void) | undefined;
    jest
      .spyOn(useConversationStore.getState(), 'create')
      .mockClear()
      .mockReturnValue(
        new Promise((resolve) => {
          created = resolve;
        }),
      );
    const sendFirst = jest
      .spyOn(useMessageStore.getState(), 'sendFirst')
      .mockClear()
      .mockReturnValue(true);
    await openScreen({ ...defaultServer(), program: noProgram }, 'training-empty');

    await press('Construire mon programme avec Murphy');
    await act(() => {
      router.push('/settings');
    });
    await act(async () => {
      created?.({ ok: true, value: conversation(CONVERSATION_ID, null) });
      await Promise.resolve();
    });

    expect(sendFirst).not.toHaveBeenCalled();
    expect(screen).toHavePathname('/settings');
  });

  it('un second appui pendant la création n’en crée pas une autre', async () => {
    const create = jest
      .spyOn(useConversationStore.getState(), 'create')
      .mockClear()
      .mockReturnValue(new Promise(() => undefined));
    await openScreen({ ...defaultServer(), program: noProgram }, 'training-empty');

    await press('Construire mon programme avec Murphy');
    await press('Construire mon programme avec Murphy');

    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('onglet Semaine', () => {
  it('montre les trois onglets, Semaine choisi', async () => {
    await openScreen();

    expect(screen.getByTestId('training-tabs').props['accessibilityRole']).toBe('tablist');
    expect(screen.getByRole('tab', { name: 'Semaine' })).toBeSelected();
    expect(screen.getByRole('tab', { name: 'Historique' })).not.toBeSelected();
    expect(screen.getByRole('tab', { name: 'Profil' })).not.toBeSelected();
    expect(flatStyle(screen.getByRole('tab', { name: 'Profil' }))).toMatchObject({
      minHeight: MIN_TOUCH,
    });
  });

  it('peint la carte de l’objectif en dégradé, du violet sombre au fond des cartes', async () => {
    await openScreen();

    // react-native-svg hands its stops to the native view as [offset, ARGB, offset, ARGB].
    expect(gradientStops()).toEqual([
      0,
      argb(trainingColors.goalBackground),
      1,
      argb(trainingColors.goalGradientEnd),
    ]);
    expect(flatStyle(screen.getByTestId('training-goal'))).toMatchObject({
      overflow: 'hidden',
      borderColor: trainingColors.goalLine,
    });
  });

  // La carte du programme (titre, cycle, frise, phases, feuille d'une semaine, programme à venir
  // ou terminé) : trainingProgram.test.tsx.

  it('montre les sept jours, les jours sans séance en repos', async () => {
    await openScreen();

    const rows = screen.getAllByTestId('training-day');
    expect(rows.map((row) => row.props['accessibilityLabel'] as unknown)).toEqual([
      'lundi 28, Renfo maison · haut du corps, 35 min · difficulté 6/10, Fait',
      'mardi 29, Footing, 6,1 km · 41 min · 6:43 /km, Fait',
      'mercredi 30, Salle · bas du corps et genou, 50 min · 18 h 30, Aujourd’hui',
      'jeudi 31, Repos',
      'vendredi 1, Fractionné court, 45 min, Déplacé',
      'samedi 2, Sortie longue en trail, 1 h 10, Sautée',
      'dimanche 3, Repos, Bilan de la semaine à 19 h',
    ]);
    expect(within(nth(rows, 0)).getByText('LUN')).toBeOnTheScreen();
    expect(within(nth(rows, 0)).getByText('28')).toBeOnTheScreen();
  });

  it('montre les 9 jours d’une semaine 1 commencée un samedi, le bilan au second dimanche seulement', async () => {
    await openScreen({
      ...defaultServer(),
      program: {
        ...activeProgram,
        program: { ...program, startDay: '2026-12-19' },
        currentWeek: 1,
        sessions: [],
        today: '2026-12-20',
      },
    });

    const rows = screen.getAllByTestId('training-day');
    expect(rows.map((row) => row.props['accessibilityLabel'] as unknown)).toEqual([
      'samedi 19, Repos',
      'dimanche 20, aujourd’hui, Repos',
      'lundi 21, Repos',
      'mardi 22, Repos',
      'mercredi 23, Repos',
      'jeudi 24, Repos',
      'vendredi 25, Repos',
      'samedi 26, Repos',
      'dimanche 27, Repos, Bilan de la semaine à 19 h',
    ]);
  });

  it('pose une icône Lucide par type de séance, la lune pour le repos', async () => {
    await openScreen();

    const icons = (type: string) =>
      screen.queryAllByTestId(`training-type-${type}`, { includeHiddenElements: true });
    expect(icons('home')).toHaveLength(1);
    expect(icons('run')).toHaveLength(2);
    expect(icons('gym')).toHaveLength(1);
    expect(icons('trail')).toHaveLength(1);
    expect(icons('rest')).toHaveLength(2);
  });

  it('montre les états « Fait », « Aujourd’hui », « Déplacé » et « Sautée »', async () => {
    await openScreen();

    expect(screen.getAllByText('Fait')).toHaveLength(2);
    expect(screen.getByText('Aujourd’hui')).toBeOnTheScreen();
    expect(screen.getByText('Déplacé')).toBeOnTheScreen();
    expect(screen.getByText('Sautée')).toBeOnTheScreen();
    expect(flatStyle(nth(screen.getAllByText('Fait'), 0))).toMatchObject({
      color: colors.success,
      backgroundColor: colors.successBackground,
    });
    expect(flatStyle(screen.getByText('Aujourd’hui'))).toMatchObject({
      color: colors.onPrimaryButton,
      backgroundColor: colors.accent,
    });
  });

  it('dit « aujourd’hui » au lecteur d’écran quand aucun badge ne le dit', async () => {
    await openScreen({
      ...defaultServer(),
      program: {
        ...activeProgram,
        today: '2026-12-31',
        sessions: [...activeProgram.sessions.filter((one) => one.day !== '2026-12-28')],
      },
    });

    const labels = screen
      .getAllByTestId('training-day')
      .map((row) => row.props['accessibilityLabel'] as unknown);
    expect(labels[3]).toBe('jeudi 31, aujourd’hui, Repos');
    expect(labels[0]).toBe('lundi 28, Repos');
  });

  it('dit « aujourd’hui » d’une séance du jour déjà faite', async () => {
    await openScreen({ ...defaultServer(), program: { ...activeProgram, today: '2026-12-28' } });

    expect(nth(screen.getAllByTestId('training-day'), 0).props['accessibilityLabel']).toBe(
      'lundi 28, aujourd’hui, Renfo maison · haut du corps, 35 min · difficulté 6/10, Fait',
    );
  });

  it('éclaire la ligne d’aujourd’hui', async () => {
    await openScreen();

    const rows = screen.getAllByTestId('training-day');
    expect(flatStyle(nth(rows, 2))).toMatchObject({ backgroundColor: trainingColors.todayRow });
    expect(flatStyle(nth(rows, 1)).backgroundColor).toBeUndefined();
  });

  it('montre deux séances d’un même jour sur deux lignes', async () => {
    const extra = {
      ...nth(activeProgram.sessions, 2),
      id: 'a1b2c3d4-0000-4000-8000-0000000000f1',
      exercises: [],
    };
    await openScreen({
      ...defaultServer(),
      program: {
        ...activeProgram,
        sessions: [...activeProgram.sessions, { ...extra, time: '07:00', title: 'Gainage' }],
      },
    });

    const labels = screen
      .getAllByTestId('training-day')
      .map((row) => row.props['accessibilityLabel'] as unknown);
    expect(labels).toHaveLength(8);
    expect(labels[2]).toBe('mercredi 30, Gainage, 50 min · 7 h, Aujourd’hui');
  });

  it('tait la ligne du bilan sans profil', async () => {
    await openScreen({ ...defaultServer(), profile: null });

    const rows = screen.getAllByTestId('training-day');
    expect(rows[6]?.props['accessibilityLabel']).toBe('dimanche 3, Repos');
  });

  it('relit la page quand elle revient au premier plan', async () => {
    const requests = await openScreen();
    const reads = () => requests.filter((request) => request.path === '/training/program').length;
    // La page, et le bilan de la semaine (#336) au démarrage.
    expect(reads()).toBe(2);

    await act(() => {
      router.push('/settings');
    });
    await act(() => {
      router.back();
    });

    await waitFor(() => {
      expect(reads()).toBe(3);
    });
  });

  it('une relecture qui échoue garde la semaine, avec « Pas pu actualiser · Réessayer » (#520)', async () => {
    const state = defaultServer();
    await openScreen(state);

    // Une erreur du serveur : sans réseau, la page se lit depuis la copie (#463).
    state.program = SERVER_ERROR;
    await act(() => {
      router.push('/settings');
    });
    await act(() => {
      router.back();
    });

    const banner = await screen.findByRole('button', { name: 'Pas pu actualiser. Réessayer' });
    expect(screen.getByTestId('training-content')).toBeOnTheScreen();
    expect(screen.queryByTestId('training-failed')).toBeNull();

    state.program = activeProgram;
    await fireEvent.press(banner);

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Pas pu actualiser. Réessayer' })).toBeNull();
    });
    expect(screen.getByTestId('training-content')).toBeOnTheScreen();
  });

  it('la page et son onglet en échec tous les deux : un seul bandeau « Pas pu actualiser » (#520)', async () => {
    const state = defaultServer();
    const requests = await openScreen(state);
    await openTab('Profil');
    await screen.findByTestId('training-profile');
    const painReads = () =>
      requests.filter((one) => one.method === 'GET' && one.path === '/training/pains').length;
    const before = painReads();

    state.program = SERVER_ERROR;
    state.pains = SERVER_ERROR;
    await act(() => {
      router.push('/settings');
    });
    await act(() => {
      router.back();
    });

    await screen.findByRole('button', { name: 'Pas pu actualiser. Réessayer' });
    // L'onglet a lui aussi relu, et échoué ; la page lit aussi les douleurs, pour la copie (#463).
    await waitFor(() => {
      expect(painReads()).toBe(before + 2);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByRole('button', { name: 'Pas pu actualiser. Réessayer' })).toHaveLength(1);
  });

  it('« Commencer la séance du jour » ouvre la séance prévue aujourd’hui', async () => {
    await openScreen();

    await press('Commencer la séance du jour');

    expect(await screen.findByTestId('session-content')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/sessions/${wednesdayGym.id}`);
  });

  it('sans séance prévue aujourd’hui, pas de bouton « Commencer la séance du jour »', async () => {
    await openScreen({ ...defaultServer(), program: { ...activeProgram, today: '2026-12-31' } });
    expect(screen.queryByRole('button', { name: 'Commencer la séance du jour' })).toBeNull();

    await openScreen({
      ...defaultServer(),
      program: {
        ...activeProgram,
        sessions: activeProgram.sessions.map((one) =>
          one.id === wednesdayGym.id ? { ...one, status: 'done' as const } : one,
        ),
      },
    });
    expect(screen.queryByRole('button', { name: 'Commencer la séance du jour' })).toBeNull();
  });

  it('un toucher sur une séance de la semaine l’ouvre', async () => {
    await openScreen();

    const rows = screen.getAllByTestId('training-day');
    expect(nth(rows, 4)).toHaveProp('accessibilityRole', 'button');
    await fireEvent.press(nth(rows, 4));

    expect(await screen.findByTestId('session-content')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/sessions/${fridayIntervals.id}`);
  });

  it('un jour de repos ne s’ouvre pas', async () => {
    await openScreen();

    expect(
      nth(screen.getAllByTestId('training-day'), 3).props['accessibilityRole'],
    ).toBeUndefined();
  });
});

describe('onglet Historique', () => {
  it('lit l’historique, les douleurs et les progrès', async () => {
    const requests = await openScreen();
    await openTab('Historique');

    expect(await screen.findByTestId('training-history')).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Historique' })).toBeSelected();
    const paths = requests.map((request) => request.path);
    expect(paths).toContain('/training/history');
    expect(paths).toContain('/training/pains');
    expect(paths).toContain('/training/progress');
  });

  it('range les séances faites par semaine, avec le compte des prévues', async () => {
    await openScreen();
    await openTab('Historique');
    await screen.findByTestId('training-history');

    expect(screen.getByText('Cette semaine')).toBeOnTheScreen();
    expect(screen.getByText('2 séances sur 5')).toBeOnTheScreen();
    expect(screen.getByText('Semaine 2')).toBeOnTheScreen();
    expect(screen.getByText('3 séances sur 4')).toBeOnTheScreen();
    expect(screen.getByText('Footing · mar. 29')).toBeOnTheScreen();
    expect(screen.getByText('6,1 km · 41 min · 6:43 /km · ressenti 4/10')).toBeOnTheScreen();
    expect(
      screen.getByText('35 min · ressenti 6/10 · Genou droit, sous la rotule : 2/10'),
    ).toBeOnTheScreen();
    expect(screen.getByText('9,4 km · 1 h 05 · 6:55 /km · 180 m D+')).toBeOnTheScreen();
  });

  it('montre les séances de chaque semaine de la plus récente à la plus ancienne', async () => {
    await openScreen();
    await openTab('Historique');
    await screen.findByTestId('training-history');

    const titles = screen
      .getAllByText(/ · (lun|mar|mer|jeu|ven|sam|dim)\. \d+$/)
      .map((title) => title.props['children'] as unknown);
    expect(titles).toEqual([
      'Footing · mar. 29',
      'Renfo maison · haut du corps · lun. 28',
      'Sortie longue · sam. 26',
      'Salle · mer. 23',
      'Salle · haut du corps · lun. 21',
    ]);
  });

  it('montre les 3 lignes de progrès les plus récentes, puis « Voir tous les progrès »', async () => {
    await openScreen();
    await openTab('Historique');

    expect(await screen.findByText('Progrès')).toBeOnTheScreen();
    const rows = screen.getAllByTestId('progress-row');
    expect(rows).toHaveLength(3);
    expect(nth(rows, 0)).toHaveProp(
      'accessibilityLabel',
      'Presse à cuisses, charge max, 4 séances : 40 kg, en progrès de +5',
    );
    expect(within(nth(rows, 0)).getByText('Charge max')).toBeOnTheScreen();
    expect(within(nth(rows, 0)).getByText('40 kg')).toBeOnTheScreen();
    expect(within(nth(rows, 0)).getByText('+5')).toBeOnTheScreen();
    expect(within(nth(rows, 1)).getByText('14 rép.')).toBeOnTheScreen();
    expect(within(nth(rows, 2)).getByText('Course')).toBeOnTheScreen();
    expect(within(nth(rows, 2)).getByText('Allure moyenne')).toBeOnTheScreen();
    expect(within(nth(rows, 2)).getByText('6:31 /km')).toBeOnTheScreen();
    expect(within(nth(rows, 2)).getByText('−12 s')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Voir tous les progrès (7)' })).toBeOnTheScreen();
  });

  it('« Voir tous les progrès » ouvre l’écran Progrès', async () => {
    await openScreen();
    await openTab('Historique');

    await fireEvent.press(await screen.findByRole('button', { name: 'Voir tous les progrès (7)' }));

    expect(await screen.findByTestId('progress-screen')).toBeOnTheScreen();
    expect(screen).toHavePathname('/progress');
  });

  it('une ligne des progrès ouvre son écran', async () => {
    await openScreen();
    await openTab('Historique');

    await fireEvent.press(await screen.findByRole('button', { name: /^Pompes, / }));

    expect(await screen.findByTestId('progress-exercise-screen')).toBeOnTheScreen();
    expect(await screen.findByText('Répétitions max en une série')).toBeOnTheScreen();
  });

  it('sans progrès encore, dit qu’ils viendront', async () => {
    await openScreen({ ...defaultServer(), progress: { exercises: [], runs: [] } });
    await openTab('Historique');

    expect(await screen.findByText('Progrès')).toBeOnTheScreen();
    expect(
      screen.getByText('Tes progrès apparaîtront ici dès ta première série notée.'),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Voir tous les progrès/ })).toBeNull();
  });

  it('montre les exercices d’une séance faite ; un exercice du catalogue ouvre sa fiche', async () => {
    const requests = await openScreen();
    await openTab('Historique');
    await screen.findByTestId('training-history');

    await fireEvent.press(screen.getByRole('button', { name: 'Développé couché' }));

    expect(await screen.findByTestId('exercise-content')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/exercises/${BENCH_ID}`);
    expect(requests.map((request) => request.path)).toContain(`/exercises/${BENCH_ID}`);
  });

  it('montre un exercice libre comme du texte, sans fiche', async () => {
    const [week] = history.weeks;
    const [home] = week?.sessions ?? [];
    if (week === undefined || home === undefined) throw new Error('historique de test incomplet');
    const free = {
      ...home,
      exercises: [
        {
          id: 'a1b2c3d4-0000-4000-9000-0000000000f1',
          sessionId: home.id,
          position: 0,
          exerciseId: null,
          name: 'Gainage sur les coudes',
          sets: 3,
          reps: null,
          durationSeconds: 30,
          loadKg: null,
          restSeconds: 45,
          painTip: null,
        },
      ],
    };
    await openScreen({
      ...defaultServer(),
      history: { weeks: [{ ...week, sessions: [free] }, ...history.weeks.slice(1)] },
    });
    await openTab('Historique');
    await screen.findByTestId('training-history');

    expect(screen.getByText('Gainage sur les coudes')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Gainage sur les coudes' })).toBeNull();
  });

  it('tait les progrès quand leur lecture échoue, l’historique reste', async () => {
    await openScreen({
      ...defaultServer(),
      progress: envelope(500, 'internal', 'Erreur interne du serveur.'),
    });
    await openTab('Historique');
    await screen.findByTestId('training-history');

    expect(screen.getByText('Footing · mar. 29')).toBeOnTheScreen();
    expect(screen.queryByText('Progrès')).toBeNull();
  });

  it('se passe des douleurs quand leur lecture échoue', async () => {
    await openScreen({ ...defaultServer(), pains: OFFLINE });
    await openTab('Historique');
    await screen.findByTestId('training-history');

    expect(screen.getByText('35 min · ressenti 6/10')).toBeOnTheScreen();
  });

  it('sans séance faite, le dit', async () => {
    await openScreen({ ...defaultServer(), history: { weeks: [] } });
    await openTab('Historique');

    expect(await screen.findByText('Aucune séance faite pour l’instant.')).toBeOnTheScreen();
  });

  it('dit l’échec de la lecture, et « Réessayer » la refait', async () => {
    const state: TrainingServer = { ...defaultServer(), history: SERVER_ERROR };
    await openScreen(state);
    await openTab('Historique');

    expect(await screen.findByTestId('training-tab-failed')).toHaveTextContent(
      'Le serveur a eu un souci.',
    );
    state.history = history;
    await press('Réessayer');

    expect(await screen.findByTestId('training-history')).toBeOnTheScreen();
  });

  it('revient à la semaine par son onglet', async () => {
    await openScreen();
    await openTab('Historique');
    await screen.findByTestId('training-history');

    await openTab('Semaine');

    expect(screen.getByTestId('training-goal')).toBeOnTheScreen();
  });
});

describe('onglet Profil', () => {
  async function openProfile(state: TrainingServer = defaultServer()) {
    const requests = await openScreen(state);
    await openTab('Profil');
    await screen.findByTestId('training-profile');
    return requests;
  }

  it('montre les douleurs suivies, leur niveau et ce qui les réveille', async () => {
    await openProfile();

    expect(screen.getByText('Mes douleurs')).toBeOnTheScreen();
    const pains = screen.getAllByTestId('training-pain');
    expect(pains).toHaveLength(2);
    expect(within(nth(pains, 0)).getByText('Genou droit, sous la rotule')).toBeOnTheScreen();
    expect(within(nth(pains, 0)).getByText('2/10')).toBeOnTheScreen();
    expect(
      within(nth(pains, 0)).getByText(
        'Depuis 6 mois · réveillée par : les escaliers et la descente',
      ),
    ).toBeOnTheScreen();
    expect(within(nth(pains, 0)).getByLabelText('De 5/10 à 2/10 en 3 relevés')).toBeOnTheScreen();
    // Les dates sont dites depuis le jour du serveur, le mercredi 30 décembre.
    expect(within(nth(pains, 0)).getByText('il y a 2 sem. · 5')).toBeOnTheScreen();
    expect(within(nth(pains, 0)).getByText('hier · 2')).toBeOnTheScreen();
    expect(flatStyle(within(nth(pains, 0)).getByText('2/10'))).toMatchObject({
      color: colors.success,
      backgroundColor: colors.successBackground,
    });
    expect(within(nth(pains, 1)).getByText('Bas du dos')).toBeOnTheScreen();
    expect(within(nth(pains, 1)).getByText('Pas encore de relevé.')).toBeOnTheScreen();
    // Une douleur close n'est plus suivie : elle n'apparaît pas.
    expect(screen.queryByText('Épaule gauche')).toBeNull();
  });

  it('passe une douleur à l’orange quand son intensité monte, au rouge au-delà de 5/10', async () => {
    const up = {
      ...kneeHistory,
      // Le genou : 5, 3, puis 4 : le dernier relevé monte.
      logs: kneeHistory.logs.map((log) =>
        log.moment === 'during' && log.value === 2 ? { ...log, value: 4 } : log,
      ),
    };
    const high: TrainingPainHistoryResponse = {
      ...backHistory,
      logs: [
        {
          id: 'a1b2c3d4-0000-4000-b000-0000000000b1',
          painId: BACK_ID,
          at: '2026-12-28T19:00:00.000Z',
          moment: 'check',
          value: 7,
          sessionId: null,
        },
      ],
    };
    await openProfile({ ...defaultServer(), painHistories: { [KNEE_ID]: up, [BACK_ID]: high } });

    const pains = screen.getAllByTestId('training-pain');
    expect(flatStyle(within(nth(pains, 0)).getByText('4/10'))).toMatchObject({
      color: trainingColors.painOrange,
      backgroundColor: trainingColors.painOrangeBackground,
    });
    expect(flatStyle(within(nth(pains, 1)).getByText('7/10'))).toMatchObject({
      color: colors.danger,
      backgroundColor: colors.dangerBackground,
    });
  });

  it('passe une douleur à l’orange quand le lendemain va moins bien', async () => {
    // Le lendemain de la séance du lundi 28, le genou va moins bien.
    const worse: TrainingPainHistoryResponse = {
      ...kneeHistory,
      logs: [
        ...kneeHistory.logs,
        {
          id: 'a1b2c3d4-0000-4000-b000-000000000005',
          painId: KNEE_ID,
          at: '2026-12-29T07:00:00.000Z',
          moment: 'next_morning',
          value: 'worse',
          sessionId: 'a1b2c3d4-0000-4000-8000-000000000101',
        },
      ],
    };
    await openProfile({
      ...defaultServer(),
      painHistories: { ...defaultServer().painHistories, [KNEE_ID]: worse },
    });

    expect(
      flatStyle(within(nth(screen.getAllByTestId('training-pain'), 0)).getByText('2/10')),
    ).toMatchObject({
      color: trainingColors.painOrange,
      backgroundColor: trainingColors.painOrangeBackground,
    });
  });

  it('montre un seul relevé en un point', async () => {
    const once = { ...kneeHistory, logs: [nth(kneeHistory.logs, 0)] };
    await openProfile({
      ...defaultServer(),
      painHistories: { ...defaultServer().painHistories, [KNEE_ID]: once },
    });

    const knees = nth(screen.getAllByTestId('training-pain'), 0);
    expect(within(knees).getByText('5/10')).toBeOnTheScreen();
    expect(within(knees).getByLabelText('5/10 en 1 relevé')).toBeOnTheScreen();
    expect(within(knees).getByText('il y a 2 sem. · 5')).toBeOnTheScreen();
  });

  it('dit « Relevés indisponibles. » sans niveau quand l’historique d’une douleur est illisible', async () => {
    await openProfile({
      ...defaultServer(),
      painHistories: { ...defaultServer().painHistories, [KNEE_ID]: OFFLINE },
    });

    const knees = nth(screen.getAllByTestId('training-pain'), 0);
    expect(within(knees).getByText('Relevés indisponibles.')).toBeOnTheScreen();
    expect(within(knees).queryByText(/\/10$/)).toBeNull();
    expect(within(knees).queryByText('Pas encore de relevé.')).toBeNull();
    expect(
      within(nth(screen.getAllByTestId('training-pain'), 1)).getByText('Pas encore de relevé.'),
    ).toBeOnTheScreen();
  });

  it('montre le matériel et les disponibilités', async () => {
    await openProfile();

    expect(screen.getByText('Le reste du profil')).toBeOnTheScreen();
    expect(screen.getByText('Matériel')).toBeOnTheScreen();
    expect(screen.getByText('salle · haltères 4–12 kg à la maison')).toBeOnTheScreen();
    expect(screen.getByText('Disponibilités')).toBeOnTheScreen();
    expect(screen.getByText('4 séances · 1 h max en semaine · 2 h le week-end')).toBeOnTheScreen();
  });

  it('dit l’absence de douleur et de profil', async () => {
    await openProfile({ ...defaultServer(), pains: [resolvedPain], profile: null });

    expect(screen.getByText('Aucune douleur suivie.')).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Pas encore de profil : Murphy le remplit avec toi en construisant ton programme.',
      ),
    ).toBeOnTheScreen();
  });

  it('dit l’échec de la lecture des douleurs, et « Réessayer » la refait', async () => {
    // Une erreur du serveur : sans réseau, l'onglet le dit autrement (#463).
    const state: TrainingServer = { ...defaultServer(), pains: SERVER_ERROR };
    await openScreen(state);
    await openTab('Profil');

    expect(await screen.findByTestId('training-tab-failed')).toBeOnTheScreen();
    state.pains = [knee];
    await press('Réessayer');

    expect(await screen.findByTestId('training-profile')).toBeOnTheScreen();
  });

  it('« Ajouter » suit une nouvelle douleur, puis relit les douleurs', async () => {
    const state = defaultServer();
    const requests = await openProfile(state);

    await press('Ajouter une douleur');
    expect(screen.getByText('Nouvelle douleur')).toBeOnTheScreen();
    await fireEvent.changeText(screen.getByTestId('training-pain-zone'), '  Cheville gauche  ');
    await fireEvent.changeText(screen.getByTestId('training-pain-since'), 'Depuis une semaine');
    state.pains = [
      knee,
      back,
      { ...back, id: 'a1b2c3d4-0000-4000-8000-0000000000a9', zone: 'Cheville gauche' },
    ];
    await press('Suivre');

    await waitFor(() => {
      expect(screen.queryByText('Nouvelle douleur')).toBeNull();
    });
    const created = requests.find(
      (request) => request.method === 'POST' && request.path === '/training/pains',
    );
    expect(created?.body).toEqual({
      zone: 'Cheville gauche',
      since: 'Depuis une semaine',
      trigger: null,
    });
    expect(await screen.findByText('Cheville gauche')).toBeOnTheScreen();
  });

  it('« Suivant » passe au champ suivant, « OK » au dernier envoie la douleur', async () => {
    const requests = await openProfile();
    const posts = () => requests.filter((request) => request.method === 'POST');

    await press('Ajouter une douleur');
    await fireEvent.changeText(screen.getByTestId('training-pain-zone'), 'Cheville gauche');
    await fireEvent(screen.getByTestId('training-pain-zone'), 'submitEditing');
    await fireEvent(screen.getByTestId('training-pain-since'), 'submitEditing');
    expect(posts()).toHaveLength(0);

    await fireEvent(screen.getByTestId('training-pain-trigger'), 'submitEditing');

    await waitFor(() => {
      expect(posts()).toHaveLength(1);
    });
    expect(nth(posts(), 0).body).toEqual({ zone: 'Cheville gauche', since: null, trigger: null });
  });

  it('« Suivre » attend une zone', async () => {
    const requests = await openProfile();

    await press('Ajouter une douleur');
    await fireEvent.changeText(screen.getByTestId('training-pain-zone'), '   ');

    expect(screen.getByRole('button', { name: 'Suivre' })).toBeDisabled();
    expect(requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('« Suivre » refuse une zone de plus de 60 caractères', async () => {
    await openProfile();

    await press('Ajouter une douleur');
    await fireEvent.changeText(screen.getByTestId('training-pain-zone'), 'g'.repeat(61));
    expect(screen.getByRole('button', { name: 'Suivre' })).toBeDisabled();

    await fireEvent.changeText(screen.getByTestId('training-pain-zone'), 'g'.repeat(60));
    expect(screen.getByRole('button', { name: 'Suivre' })).toBeEnabled();
  });

  it('invite à en parler à Murphy pour qu’il adapte le programme', async () => {
    await openProfile();

    await press('Ajouter une douleur');

    expect(
      screen.getByText('Parle-en à Murphy pour qu’il adapte ton programme.'),
    ).toBeOnTheScreen();
  });

  it('montre le refus du serveur dans le panneau, qui reste ouvert', async () => {
    await openProfile({
      ...defaultServer(),
      createPain: envelope(409, 'conflict', 'Tu suis déjà 30 douleurs : ferme-en une d’abord.'),
    });

    await press('Ajouter une douleur');
    await fireEvent.changeText(screen.getByTestId('training-pain-zone'), 'Cheville gauche');
    await press('Suivre');

    expect(
      await screen.findByText('Tu suis déjà 30 douleurs : ferme-en une d’abord.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Nouvelle douleur')).toBeOnTheScreen();
  });

  it('« Annuler » ferme le panneau sans rien envoyer', async () => {
    const requests = await openProfile();

    await press('Ajouter une douleur');
    await press('Annuler');

    await waitFor(() => {
      expect(screen.queryByText('Nouvelle douleur')).toBeNull();
    });
    expect(requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('ne donne le focus qu’au premier champ du panneau', async () => {
    await openProfile();

    await press('Ajouter une douleur');

    expect(screen.getByTestId('training-pain-zone').props['autoFocus']).toBe(true);
    expect(screen.getByTestId('training-pain-since').props['autoFocus']).toBe(false);
    expect(screen.getByTestId('training-pain-trigger').props['autoFocus']).toBe(false);
  });
});

describe('depuis le menu des outils', () => {
  it('l’entrée « Entraînement » ouvre la page', async () => {
    serve(
      fetchMock,
      BASE,
      (request) => answer(defaultServer(), request.method, request.path) ?? json({}),
    );
    await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
    await screen.findByTestId('chat-screen');

    await press('Ouvrir les outils');
    await press(/^Entraînement/);

    expect(await screen.findByTestId('training-screen')).toBeOnTheScreen();
    expect(screen).toHavePathname('/training');
  });
});

describe('sans réseau (#463)', () => {
  /** Wednesday 30 December 2026, 18:02 at Kiritimati: when the copy was kept. */
  const KEPT_AT = new Date('2026-12-30T04:02:00Z');

  async function keepWeek(pains?: TrainingPain[]): Promise<void> {
    jest.setSystemTime(KEPT_AT);
    // The copy is tied to the server of the Réglages: those of the tests.
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    await weekCopy.keepWeek(weekCopy.startRead(), activeProgram, profile, pains);
    useSettingsStore.setState({ settings });
  }

  function offlineServer(): TrainingServer {
    return {
      ...defaultServer(),
      program: OFFLINE,
      profile: OFFLINE,
      pains: OFFLINE,
      history: OFFLINE,
      progress: OFFLINE,
    };
  }

  function band() {
    return screen.getByTestId('offline-band');
  }

  it('chaque lecture réussie garde la semaine et le profil sur le téléphone', async () => {
    await openScreen();

    await waitFor(async () => {
      expect(await weekCopy.read()).toMatchObject({ active: activeProgram, profile });
    });
  });

  it('chaque lecture réussie garde aussi les douleurs, pour le ressenti et le Profil (#463 C)', async () => {
    await openScreen();

    await waitFor(async () => {
      expect(await weekCopy.read()).toMatchObject({ pains: [knee, back, resolvedPain] });
    });
  });

  it('l’onglet Profil, sans réseau, montre les douleurs gardées sans redire l’échec du réseau', async () => {
    await keepWeek([knee, back, resolvedPain]);
    await openScreen(offlineServer());

    await openTab('Profil');

    expect(await screen.findByText(knee.zone)).toBeOnTheScreen();
    expect(screen.getByText(back.zone)).toBeOnTheScreen();
    // Une douleur résolue n'est plus suivie.
    expect(screen.queryByText(resolvedPain.zone)).toBeNull();
    expect(screen.queryByText(/Murphy fait dodo/)).toBeNull();
    expect(screen.queryByTestId('training-tab-failed')).toBeNull();
    expect(band()).toHaveTextContent(/^Hors connexion$/);
  });

  it('sans douleurs gardées, l’onglet Profil dit qu’elles s’afficheront avec le réseau', async () => {
    await keepWeek();
    await openScreen(offlineServer());

    await openTab('Profil');

    expect(await screen.findByText('Les douleurs s’afficheront avec le réseau.')).toBeOnTheScreen();
    expect(screen.queryByText(/Murphy fait dodo/)).toBeNull();
    expect(screen.queryByTestId('training-tab-failed')).toBeNull();
  });

  it('l’onglet Semaine s’affiche depuis la copie, avec « Hors connexion · semaine gardée… »', async () => {
    await keepWeek();

    await openScreen(offlineServer());

    expect(screen.getByRole('button', { name: /^mercredi 30, Salle/ })).toBeOnTheScreen();
    expect(band()).toHaveTextContent('Hors connexion · semaine gardée mer. 30 à 18:02');
    // Le bandeau discret remplace « Murphy fait dodo ».
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    expect(screen.queryByTestId('refresh-failed')).toBeNull();
    expect(useConversationStore.getState().connectivity).toBe('offline');
  });

  it('le bandeau est sous les onglets, comme dans la maquette', async () => {
    await keepWeek();
    await openScreen(offlineServer());

    const content = screen.getByTestId('training-content');
    const children = (content.children as { props: { testID?: string } }[]).map(
      (child) => child.props.testID,
    );
    expect(children.indexOf('offline-band')).toBe(children.indexOf('training-tabs') + 1);
  });

  it('sans copie, dit l’échec sous le bandeau', async () => {
    await openScreen(offlineServer(), 'training-failed');

    expect(band()).toHaveTextContent('Hors connexion');
    expect(screen.getByTestId('training-failed')).toHaveTextContent(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
  });

  it('l’Historique s’affichera avec le réseau', async () => {
    await keepWeek();
    await openScreen(offlineServer());

    await openTab('Historique');

    expect(await screen.findByText('L’historique s’affichera avec le réseau.')).toBeOnTheScreen();
    expect(screen.queryByTestId('training-tab-failed')).toBeNull();
    // Hors de l'onglet Semaine, le bandeau ne parle pas de la semaine gardée.
    expect(band()).toHaveTextContent(/^Hors connexion$/);
  });

  it('au retour du réseau, la page et l’Historique se relisent, et le bandeau s’en va', async () => {
    await keepWeek();
    const state = offlineServer();
    const requests = await openScreen(state);
    await openTab('Historique');
    await screen.findByText('L’historique s’affichera avec le réseau.');
    const reads = (path: string) => requests.filter((request) => request.path === path).length;
    const before = reads('/training/program');

    // Le réseau revient : la vérification de /health toutes les 15 s le voit.
    Object.assign(state, defaultServer(), { health: json({ status: 'ok', model: 'glm-5' }) });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });

    expect(await screen.findByTestId('training-history')).toBeOnTheScreen();
    expect(requests.some((request) => request.path === '/health')).toBe(true);
    expect(reads('/training/program')).toBeGreaterThan(before);
    expect(screen.queryByTestId('offline-band')).toBeNull();
  });

  it('déjà hors connexion, la copie s’affiche tout de suite, puis la lecture du serveur la remplace', async () => {
    await keepWeek();
    useConversationStore.setState({ connectivity: 'offline' });
    let give: (response: Response) => void = () => undefined;
    const programRead = new Promise<Response>((resolve) => {
      give = resolve;
    });
    serve(fetchMock, BASE, (request) => {
      // Un Wi-Fi sans Internet : la lecture du programme traîne.
      if (request.path === '/training/program') return programRead.then((one) => one.clone());
      const response = answer(defaultServer(), request.method, request.path);
      if (response === undefined) throw new Error(`Requête inattendue : ${request.path}`);
      return response.clone();
    });
    jest.setSystemTime(PHONE_NOW);
    await renderRouter('./src/app', { initialUrl: '/training' });

    expect(await screen.findByTestId('training-content')).toBeOnTheScreen();
    expect(band()).toHaveTextContent('Hors connexion · semaine gardée mer. 30 à 18:02');

    give(json(activeProgram));

    await waitFor(() => {
      expect(screen.queryByTestId('offline-band')).toBeNull();
    });
    expect(screen.getByTestId('training-content')).toBeOnTheScreen();
  });

  it('hors connexion, pas de « Pas pu actualiser » par-dessus le bandeau', async () => {
    const state = defaultServer();
    await openScreen(state);
    await openTab('Historique');
    await screen.findByTestId('training-history');

    Object.assign(state, offlineServer());
    await act(() => {
      router.push('/settings');
    });
    await act(() => {
      router.back();
    });

    await waitFor(() => {
      expect(band()).toBeOnTheScreen();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId('training-history')).toBeOnTheScreen();
    expect(screen.queryByTestId('refresh-failed')).toBeNull();
  });
});
