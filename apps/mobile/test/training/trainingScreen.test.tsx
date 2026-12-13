import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import type { TrainingActiveProgramResponse, TrainingPain } from '@murphy/shared';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { colors, fontFamily, MIN_TOUCH, spacing, trainingColors } from '../../src/theme';
import { CONVERSATION_ID, conversation, envelope, json, serve } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';
import {
  BACK_ID,
  KNEE_ID,
  SQUAT_ID,
  activeProgram,
  back,
  backHistory,
  history,
  knee,
  kneeHistory,
  noProgram,
  profile,
  resolvedPain,
  squatProgress,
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

/** Wednesday 30 December 2026, 12:00 on the phone (Pacific/Kiritimati, UTC+14). */
const WEDNESDAY_NOON = new Date('2026-12-29T22:00:00Z');

/** What the fake server holds; each test changes what it needs. */
interface TrainingServer {
  program: TrainingActiveProgramResponse | Response;
  profile: typeof profile | null;
  pains: TrainingPain[] | Response;
  history: typeof history | Response;
  progress: typeof squatProgress | Response;
  createPain?: Response;
}

function defaultServer(): TrainingServer {
  return {
    program: activeProgram,
    profile,
    pains: [knee, back, resolvedPain],
    history,
    progress: squatProgress,
  };
}

const OFFLINE = new Response(null, { status: 599 });

/** The answer of the fake server to a request, `undefined` for one it does not know. */
function answer(state: TrainingServer, method: string, path: string): Response | undefined {
  const asResponse = (value: unknown) => (value instanceof Response ? value : json(value));
  if (path === '/training/program') return asResponse(state.program);
  if (path === '/training/profile') return json({ profile: state.profile });
  if (path === '/training/pains' && method === 'POST') {
    return state.createPain ?? json({ ...knee, id: 'a1b2c3d4-0000-4000-8000-0000000000a9' }, 201);
  }
  if (path === '/training/pains') {
    return state.pains instanceof Response ? state.pains : json({ pains: state.pains });
  }
  if (path === `/training/pains/${KNEE_ID}/history`) return json(kneeHistory);
  if (path === `/training/pains/${BACK_ID}/history`) return json(backHistory);
  if (path === '/training/history') return asResponse(state.history);
  if (path === `/training/progress/${SQUAT_ID}`) return asResponse(state.progress);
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
  jest.setSystemTime(WEDNESDAY_NOON);
  await renderRouter('./src/app', { initialUrl: '/training' });
  await screen.findByTestId(awaitTestId);
  return requests;
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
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

  it('montre l’objectif et l’avancée du cycle', async () => {
    await openScreen();

    const goal = screen.getByTestId('training-goal');
    expect(within(goal).getByText('Objectif')).toBeOnTheScreen();
    expect(
      within(goal).getByText('Remise en forme, puis trail de 25 km en avril'),
    ).toBeOnTheScreen();
    expect(within(goal).getByText('Semaine 3 sur 12 · phase « reprise »')).toBeOnTheScreen();
    expect(flatStyle(screen.getByTestId('training-goal-bar'))).toMatchObject({ width: '25%' });
    expect(flatStyle(goal)).toMatchObject({ backgroundColor: trainingColors.goalBackground });
  });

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

  it('éclaire la ligne d’aujourd’hui', async () => {
    await openScreen();

    const rows = screen.getAllByTestId('training-day');
    expect(flatStyle(nth(rows, 2))).toMatchObject({ backgroundColor: trainingColors.todayRow });
    expect(flatStyle(nth(rows, 1)).backgroundColor).toBeUndefined();
  });

  it('montre deux séances d’un même jour sur deux lignes', async () => {
    const extra = { ...nth(activeProgram.sessions, 2), id: 'a1b2c3d4-0000-4000-8000-0000000000f1' };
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
    expect(reads()).toBe(1);

    await act(() => {
      router.push('/settings');
    });
    await act(() => {
      router.back();
    });

    await waitFor(() => {
      expect(reads()).toBe(2);
    });
  });
});

describe('onglet Historique', () => {
  it('lit l’historique, les douleurs et les progrès de l’exercice du moment', async () => {
    const requests = await openScreen();
    await openTab('Historique');

    expect(await screen.findByTestId('training-history')).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Historique' })).toBeSelected();
    const paths = requests.map((request) => request.path);
    expect(paths).toContain('/training/history');
    expect(paths).toContain('/training/pains');
    expect(paths).toContain(`/training/progress/${SQUAT_ID}`);
  });

  it('range les séances faites par semaine, avec le compte des prévues', async () => {
    await openScreen();
    await openTab('Historique');
    await screen.findByTestId('training-history');

    expect(screen.getByText('Cette semaine')).toBeOnTheScreen();
    expect(screen.getByText('2 séances sur 5')).toBeOnTheScreen();
    expect(screen.getByText('Semaine 2')).toBeOnTheScreen();
    expect(screen.getByText('2 séances sur 4')).toBeOnTheScreen();
    expect(screen.getByText('Footing · mar. 29')).toBeOnTheScreen();
    expect(screen.getByText('6,1 km · 41 min · 6:43 /km · ressenti 4/10')).toBeOnTheScreen();
    expect(
      screen.getByText('35 min · ressenti 6/10 · Genou droit, sous la rotule : 2/10'),
    ).toBeOnTheScreen();
    expect(screen.getByText('9,4 km · 1 h 05 · 6:55 /km · 180 m D+')).toBeOnTheScreen();
  });

  it('montre la courbe des progrès de l’exercice', async () => {
    await openScreen();
    await openTab('Historique');

    expect(await screen.findByText('Progrès')).toBeOnTheScreen();
    expect(screen.getByText('Squat avec haltères, charge de travail')).toBeOnTheScreen();
    expect(screen.getByLabelText('De 10 kg à 16 kg en 4 séances')).toBeOnTheScreen();
    expect(screen.getByText('10 kg')).toBeOnTheScreen();
    expect(screen.getByText('16 kg')).toBeOnTheScreen();
  });

  it('montre un seul point de progrès, et tait les séances sans charge', async () => {
    const [, , third] = squatProgress.points;
    if (third === undefined) throw new Error('Progrès incomplets');
    await openScreen({
      ...defaultServer(),
      progress: { ...squatProgress, points: [third, { ...third, maxLoadKg: null }] },
    });
    await openTab('Historique');

    expect(await screen.findByLabelText('De 14 kg à 14 kg en 1 séance')).toBeOnTheScreen();
  });

  it('tait les progrès d’un exercice fait sans aucune charge', async () => {
    await openScreen({
      ...defaultServer(),
      progress: {
        ...squatProgress,
        points: squatProgress.points.map((point) => ({ ...point, maxLoadKg: null })),
      },
    });
    await openTab('Historique');
    await screen.findByTestId('training-history');

    expect(screen.queryByText('Progrès')).toBeNull();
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
    expect(screen.queryByText('Progrès')).toBeNull();
  });

  it('dit l’échec de la lecture, et « Réessayer » la refait', async () => {
    const state: TrainingServer = { ...defaultServer(), history: OFFLINE };
    await openScreen(state);
    await openTab('Historique');

    expect(await screen.findByTestId('training-tab-failed')).toHaveTextContent(
      'Murphy fait dodo : impossible de joindre le serveur.',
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
      within(nth(pains, 0)).getByText('Depuis 6 mois · Les escaliers et la descente'),
    ).toBeOnTheScreen();
    expect(within(nth(pains, 0)).getByLabelText('De 5/10 à 2/10 en 3 relevés')).toBeOnTheScreen();
    expect(within(nth(pains, 0)).getByText('15 déc. · 5')).toBeOnTheScreen();
    expect(within(nth(pains, 0)).getByText('29 déc. · 2')).toBeOnTheScreen();
    expect(flatStyle(within(nth(pains, 0)).getByText('2/10'))).toMatchObject({
      color: colors.success,
    });
    expect(within(nth(pains, 1)).getByText('Bas du dos')).toBeOnTheScreen();
    expect(within(nth(pains, 1)).getByText('Pas encore de relevé.')).toBeOnTheScreen();
    // Une douleur close n'est plus suivie : elle n'apparaît pas.
    expect(screen.queryByText('Épaule gauche')).toBeNull();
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
    const state: TrainingServer = { ...defaultServer(), pains: OFFLINE };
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
