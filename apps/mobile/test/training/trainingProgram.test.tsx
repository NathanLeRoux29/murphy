import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import {
  ScrollView,
  StyleSheet,
  type ScrollViewInstance,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import {
  TRAINING_DESCRIBE_PHASES_MESSAGE,
  type TrainingActiveProgramResponse,
  type TrainingProfile,
} from '@murphy/shared';

import { fetch as appFetch } from '../../src/api/fetch';
import { PROGRAM_OPEN_KEY } from '../../src/components/useProgramOpen';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { colors, MIN_TOUCH, trainingColors } from '../../src/theme';
import { CONVERSATION_ID, conversation, json, serve } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, secureStoreData, seedSettings } from '../secureStore';
import { activeProgram, history, profile, program } from '../trainingFixtures';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;

// The ScrollView of React Native's Jest preset is a class whose methods are mocks, shared by
// every instance.
const scrollTo = jest.mocked(
  (ScrollView as unknown as { prototype: Pick<ScrollViewInstance, 'scrollTo'> }).prototype.scrollTo,
);

/** What the phases of the program work on (#470): made-up sentences, as the fixtures. */
const REPRISE = 'On réhabitue le corps : course facile avec un peu de marche.';
const DEVELOPPEMENT = 'On monte le volume de course d’environ 10 % par semaine.';
const AFFUTAGE = 'On baisse le volume pour arriver frais.';

/** The program of the fixtures, each of its phases described. */
const described = {
  ...program,
  phases: [
    { name: 'Reprise', startWeek: 1, endWeek: 4, focus: REPRISE },
    { name: 'Développement', startWeek: 5, endWeek: 10, focus: DEVELOPPEMENT },
    { name: 'Affûtage', startWeek: 11, endWeek: 12, focus: AFFUTAGE },
  ],
};

/** The third week of the described program, on Wednesday 30 December at noon. */
const running: TrainingActiveProgramResponse = { ...activeProgram, program: described };

interface Server {
  program: TrainingActiveProgramResponse;
  profile: TrainingProfile | null;
}

/** Opens the page on this fake server. */
async function openScreen(state: Server = { program: running, profile }): Promise<void> {
  serve(fetchMock, BASE, (request) => {
    if (request.path === '/training/program') return json(state.program);
    if (request.path === '/training/profile') return json({ profile: state.profile });
    if (request.path === '/training/history') return json(history);
    if (request.path === '/training/pains') return json({ pains: [] });
    if (request.path.startsWith('/training/progress/'))
      return json({ exerciseId: '', name: '', points: [] });
    if (request.path === '/conversations') return json({ conversations: [] });
    if (request.path.endsWith('/messages')) return json({ messages: [] });
    throw new Error(`Requête inattendue : ${request.path}`);
  });
  await renderRouter('./src/app', { initialUrl: '/training' });
  await screen.findByTestId('training-content');
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle & TextStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle & TextStyle>) ?? {};
}

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children: (HostNode | string)[] | null;
}

/** The host nodes of this native type, in the rendered tree. */
function hostNodes(type: string): HostNode[] {
  const found: HostNode[] = [];
  const visit = (node: HostNode | string): void => {
    if (typeof node === 'string') return;
    if (node.type === type) found.push(node);
    node.children?.forEach(visit);
  };
  [(screen.toJSON() as HostNode | HostNode[] | null) ?? []].flat().forEach(visit);
  return found;
}

/** The size the native views of the card's gradient receive: its Svg and its Rect. */
function gradientSize(): { svg: unknown[]; rect: unknown[] } {
  const [rect] = hostNodes('RNSVGRect');
  // The gradient is hidden from accessibility: looked for among the hidden elements too.
  const svg = within(screen.getByTestId('training-goal')).getByTestId('training-goal-gradient', {
    includeHiddenElements: true,
  });
  const svgStyle = flatStyle(svg);
  return {
    svg: [svgStyle.width, svgStyle.height],
    rect: [rect?.props['width'], rect?.props['height']],
  };
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

/** Unfolds the program. */
async function unfold(): Promise<void> {
  await press('Voir le programme');
}

/** Opens the page, then the sheet of the week `n`, the program unfolded. */
async function openWeek(n: number): Promise<ReturnType<typeof within>> {
  await openScreen();
  await unfold();
  await press(new RegExp(`^Semaine ${String(n)},`));
  return within(await screen.findByTestId('training-week-sheet-sheet'));
}

/** Spies the creation of a discussion and its first message. */
function spyDiscussion() {
  const create = jest
    .spyOn(useConversationStore.getState(), 'create')
    .mockClear()
    .mockResolvedValue({ ok: true, value: conversation(CONVERSATION_ID, null) });
  const sendFirst = jest
    .spyOn(useMessageStore.getState(), 'sendFirst')
    .mockClear()
    .mockReturnValue(true);
  return { create, sendFirst };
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

describe('la carte du programme, repliée', () => {
  it('dit le programme, son objectif, la semaine et la phase, et propose « Voir le programme »', async () => {
    await openScreen();

    const card = within(screen.getByTestId('training-goal'));
    expect(card.getByText('Programme')).toBeOnTheScreen();
    expect(card.getByText('Remise en forme')).toBeOnTheScreen();
    expect(card.getByText('Remise en forme, puis trail de 25 km en avril')).toBeOnTheScreen();
    expect(card.getByText('Semaine 3 sur 12 · phase « Reprise »')).toBeOnTheScreen();
    const toggle = screen.getByRole('button', { name: 'Voir le programme' });
    expect(toggle).toBeCollapsed();
    expect(flatStyle(toggle).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    // Repliée : ni les phases, ni leurs phrases, ni les cases des semaines.
    expect(screen.queryByText(REPRISE)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Semaine 4,/ })).toBeNull();
  });

  it('donne au dégradé la taille mesurée de la carte, et la suit quand elle change (#530)', async () => {
    await openScreen();

    const card = screen.getByTestId('training-goal');
    await fireEvent(card, 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 340, height: 180 } },
    });
    expect(gradientSize()).toEqual({ svg: [340, 180], rect: [340, 180] });

    // Dépliée, ou un texte sur plusieurs lignes : la carte grandit, le fond la suit.
    await fireEvent(card, 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: 340, height: 260 } },
    });
    expect(gradientSize()).toEqual({ svg: [340, 260], rect: [340, 260] });
  });

  it('montre la frise par phase, dite d’un bloc, et le nom des phases dessous', async () => {
    await openScreen();

    const timeline = screen.getByTestId('training-timeline');
    expect(timeline.props['accessibilityLabel']).toBe(
      'Semaines 1 et 2 faites, semaine 3 en cours, 9 semaines à venir',
    );
    expect(timeline.props['accessible']).toBe(true);
    const cell = (n: number) =>
      flatStyle(screen.getByTestId(`training-timeline-week-${String(n)}`));
    expect(cell(1).backgroundColor).toBe(colors.accent);
    expect(cell(2).backgroundColor).toBe(colors.accent);
    expect(cell(3).backgroundColor).toBe(colors.textStrong);
    expect(cell(4).backgroundColor).toBe(trainingColors.timelineUpcoming);
    expect(cell(12).backgroundColor).toBe(trainingColors.timelineUpcoming);
    const names = within(timeline);
    expect(names.getByText('Reprise')).toBeOnTheScreen();
    expect(names.getByText('Développement')).toBeOnTheScreen();
    expect(names.getByText('Affûtage')).toBeOnTheScreen();
  });

  it('dit sous la carte la semaine, ses dates et les séances faites', async () => {
    await openScreen();

    expect(screen.getByText('Semaine 3 · 28 déc. au 3 janv.')).toBeOnTheScreen();
    expect(screen.getByText('2 séances sur 5')).toBeOnTheScreen();
  });

  it('avant le début, dit le jour où il commence, la frise toute grise', async () => {
    await openScreen({
      program: { ...running, today: '2026-12-13', currentWeek: 1, sessions: [] },
      profile,
    });

    expect(screen.getByText('Commence le lundi 14 décembre')).toBeOnTheScreen();
    expect(screen.getByTestId('training-timeline').props['accessibilityLabel']).toBe(
      '12 semaines à venir',
    );
    for (const n of [1, 6, 12]) {
      expect(
        flatStyle(screen.getByTestId(`training-timeline-week-${String(n)}`)).backgroundColor,
      ).toBe(trainingColors.timelineUpcoming);
    }
  });

  it('après la fin, dit « Programme terminé », la frise toute violette, et propose la suite', async () => {
    const { sendFirst } = spyDiscussion();
    await openScreen({
      program: { ...running, today: '2027-03-08', currentWeek: 12, sessions: [] },
      profile,
    });

    expect(screen.getByText('Programme terminé')).toBeOnTheScreen();
    for (const n of [1, 12]) {
      expect(
        flatStyle(screen.getByTestId(`training-timeline-week-${String(n)}`)).backgroundColor,
      ).toBe(colors.accent);
    }
    await press('Préparer la suite avec Murphy');
    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(sendFirst).toHaveBeenCalledWith(
      CONVERSATION_ID,
      'Mon programme d’entraînement est terminé : aide-moi à préparer la suite.',
    );
  });
});

describe('la carte du programme, dépliée', () => {
  it('montre chaque phase : nom, semaines, état, phrase et cases des semaines', async () => {
    await openScreen({
      program: { ...running, currentWeek: 5, today: '2027-01-13', sessions: [] },
      profile,
    });
    await unfold();

    expect(screen.getByRole('button', { name: 'Masquer le programme' })).toBeExpanded();
    const rows = screen.getAllByTestId('training-phase');
    expect(rows).toHaveLength(3);
    const [reprise, developpement, affutage] = rows.map((row) => within(row));
    expect(reprise?.getByText('Reprise')).toBeOnTheScreen();
    expect(reprise?.getByText('semaines 1 à 4')).toBeOnTheScreen();
    expect(reprise?.getByText('Faite')).toBeOnTheScreen();
    expect(reprise?.getByText(REPRISE)).toBeOnTheScreen();
    expect(developpement?.getByText('semaines 5 à 10')).toBeOnTheScreen();
    expect(developpement?.getByText('En cours')).toBeOnTheScreen();
    expect(developpement?.getByText(DEVELOPPEMENT)).toBeOnTheScreen();
    expect(affutage?.getByText('semaines 11 et 12')).toBeOnTheScreen();
    expect(affutage?.getByText('À venir')).toBeOnTheScreen();
    // La phase en cours est surlignée.
    expect(rows.map((row) => flatStyle(row).backgroundColor)).toEqual([
      undefined,
      trainingColors.todayRow,
      undefined,
    ]);
    // Les cases : leur numéro, leur libellé pour les lecteurs d'écran, 44 px au moins.
    const week = (name: string) => screen.getByRole('button', { name });
    expect(week('Semaine 1, faite, 14 au 20 déc., phase « Reprise »')).toBeOnTheScreen();
    expect(week('Semaine 5, en cours, 11 au 17 janv., phase « Développement »')).toBeOnTheScreen();
    const seventh = week('Semaine 7, à venir, 25 au 31 janv., phase « Développement »');
    expect(within(seventh).getByText('7')).toBeOnTheScreen();
    expect(flatStyle(seventh)).toMatchObject({ minWidth: MIN_TOUCH, minHeight: MIN_TOUCH });
    expect(screen.getAllByRole('button', { name: /^Semaine \d+,/ })).toHaveLength(12);
    // Toutes les phases décrites : pas de bouton pour les faire décrire.
    expect(
      screen.queryByRole('button', { name: 'Faire décrire les phases par Murphy' }),
    ).toBeNull();
  });

  it('dit « Pas encore décrite. » et propose de faire décrire les phases par Murphy', async () => {
    const { sendFirst } = spyDiscussion();
    await openScreen({ program: activeProgram, profile });
    await unfold();

    expect(screen.getAllByText('Pas encore décrite.')).toHaveLength(3);
    await press('Faire décrire les phases par Murphy');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(sendFirst).toHaveBeenCalledWith(CONVERSATION_ID, TRAINING_DESCRIBE_PHASES_MESSAGE);
  });

  it('« Masquer le programme » replie la carte', async () => {
    await openScreen();
    await unfold();
    await press('Masquer le programme');

    expect(screen.getByRole('button', { name: 'Voir le programme' })).toBeOnTheScreen();
    expect(screen.queryByText(REPRISE)).toBeNull();
  });

  it('garde sur le téléphone l’état replié ou déplié, d’une visite à l’autre', async () => {
    await openScreen();
    await unfold();
    await waitFor(() => {
      expect(secureStoreData.get(PROGRAM_OPEN_KEY)).toBe('1');
    });
    await press('Masquer le programme');
    await waitFor(() => {
      expect(secureStoreData.get(PROGRAM_OPEN_KEY)).toBe('0');
    });
  });

  it('s’ouvre dépliée quand le téléphone l’a gardée ainsi', async () => {
    secureStoreData.set(PROGRAM_OPEN_KEY, '1');
    await openScreen();

    expect(screen.getByRole('button', { name: 'Masquer le programme' })).toBeOnTheScreen();
    expect(screen.getByText(REPRISE)).toBeOnTheScreen();
  });
});

describe('la feuille d’une semaine', () => {
  it('la semaine prochaine : sa phase, ce qu’elle travaille, quand ses séances arrivent', async () => {
    const sheet = await openWeek(4);

    expect(sheet.getByRole('header', { name: 'Semaine 4' })).toBeOnTheScreen();
    expect(sheet.getByText('4 au 10 janv.')).toBeOnTheScreen();
    expect(sheet.getByText('Reprise · 4e semaine sur 4')).toBeOnTheScreen();
    expect(sheet.getByText('Ce qu’elle travaille')).toBeOnTheScreen();
    expect(sheet.getByText(REPRISE)).toBeOnTheScreen();
    expect(sheet.getByTestId('training-week-coming')).toHaveTextContent(
      'Les séances arrivent dimanche 3 janv. à 19 h, au bilan de cette semaine. Murphy les prépare d’après ce que tu auras fait d’ici là.',
    );
    expect(sheet.getByText('dimanche 3 janv. à 19 h')).toBeOnTheScreen();
    expect(sheet.getByRole('button', { name: 'En parler avec Murphy' })).toBeOnTheScreen();
  });

  it('une semaine plus lointaine : au bilan de la semaine d’avant', async () => {
    const sheet = await openWeek(11);

    expect(sheet.getByText('22 au 28 févr.')).toBeOnTheScreen();
    expect(sheet.getByText('Affûtage · 1re semaine sur 2')).toBeOnTheScreen();
    expect(sheet.getByText(AFFUTAGE)).toBeOnTheScreen();
    expect(sheet.getByTestId('training-week-coming')).toHaveTextContent(
      'Les séances arrivent au bilan de la semaine 10, dimanche 21 févr. à 19 h. Murphy les prépare d’après ce que tu auras fait d’ici là.',
    );
  });

  it('le bilan passé : il est prêt', async () => {
    await openScreen({ program: { ...running, today: '2027-01-03', time: '19:30' }, profile });
    await unfold();
    await press(/^Semaine 4,/);

    expect(await screen.findByTestId('training-week-coming')).toHaveTextContent(
      'Les séances arrivent au bilan de cette semaine : il est prêt.',
    );
  });

  it('sans jour de bilan dans la semaine d’avant : les séances se préparent avec Murphy', async () => {
    // Du jeudi 17 décembre, bilan le mardi : la semaine 1 (17 au 20) n'a pas de mardi.
    await openScreen({
      program: {
        ...running,
        program: { ...described, startDay: '2026-12-17' },
        currentWeek: 1,
        today: '2026-12-18',
        sessions: [],
      },
      profile: { ...profile, reviewWeekday: 2 },
    });
    await unfold();
    await press(/^Semaine 2,/);

    expect(await screen.findByTestId('training-week-coming')).toHaveTextContent(
      'Les séances se préparent avec Murphy.',
    );
  });

  it('avant le début : la semaine 1 arrive avec le programme', async () => {
    await openScreen({
      program: { ...running, today: '2026-12-13', currentWeek: 1, sessions: [] },
      profile,
    });
    await unfold();
    await press(/^Semaine 1,/);

    expect(await screen.findByTestId('training-week-coming')).toHaveTextContent(
      'Les séances arrivent avec le programme : elles sont déjà prêtes.',
    );
  });

  it('sans profil, compte le bilan le dimanche à 19 h', async () => {
    await openScreen({ program: running, profile: null });
    await unfold();
    await press(/^Semaine 4,/);

    expect(await screen.findByTestId('training-week-coming')).toHaveTextContent(
      /^Les séances arrivent dimanche 3 janv\. à 19 h,/,
    );
  });

  it('une phase pas encore décrite : « Pas encore décrite. »', async () => {
    await openScreen({ program: activeProgram, profile });
    await unfold();
    await press(/^Semaine 4,/);

    const sheet = within(await screen.findByTestId('training-week-sheet-sheet'));
    expect(sheet.getByText('Pas encore décrite.')).toBeOnTheScreen();
  });

  it('la semaine en cours : sa phase et sa phrase seulement, « Voir ses séances » ferme', async () => {
    const sheet = await openWeek(3);

    expect(sheet.getByText('28 déc. au 3 janv. · en cours')).toBeOnTheScreen();
    expect(sheet.getByText(REPRISE)).toBeOnTheScreen();
    expect(sheet.queryByTestId('training-week-coming')).toBeNull();
    expect(sheet.queryByRole('button', { name: 'En parler avec Murphy' })).toBeNull();
    await press('Voir ses séances');

    expect(screen.queryByTestId('training-week-sheet')).toBeNull();
  });

  it('une semaine faite : « Voir dans l’Historique » ouvre l’Historique sur cette semaine', async () => {
    const sheet = await openWeek(2);
    expect(sheet.getByText('21 au 27 déc. · semaine faite')).toBeOnTheScreen();
    expect(sheet.queryByTestId('training-week-coming')).toBeNull();

    await press('Voir dans l’Historique');

    expect(screen.queryByTestId('training-week-sheet')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Historique' })).toBeSelected();
    const shown = await screen.findByTestId('training-history-week-2');
    scrollTo.mockClear();
    const layOut = (testID: string, y: number) =>
      fireEvent(screen.getByTestId(testID), 'layout', {
        nativeEvent: { layout: { x: 0, y, width: 360, height: 100 } },
      });
    await layOut('training-content', 16);
    await layOut('training-history', 60);
    await layOut(shown.props['testID'] as string, 400);

    expect(scrollTo).toHaveBeenLastCalledWith({ y: 16 + 60 + 400, animated: true });
  });

  it('« En parler avec Murphy » ouvre une discussion sur la semaine, la feuille fermée', async () => {
    const { sendFirst } = spyDiscussion();
    await openWeek(7);

    await press('En parler avec Murphy');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(sendFirst).toHaveBeenCalledWith(
      CONVERSATION_ID,
      'Parle-moi de la semaine 7 de mon programme.',
    );
  });

  it('« Fermer » et un appui à côté ferment la feuille', async () => {
    await openWeek(4);
    await press('Fermer');
    expect(screen.queryByTestId('training-week-sheet')).toBeNull();

    await press(/^Semaine 4,/);
    await screen.findByTestId('training-week-sheet');
    // Le voile, à côté de la feuille : caché aux lecteurs d'écran, qui ferment par leur geste.
    await fireEvent.press(
      screen.getByRole('button', { name: 'Fermer le panneau', includeHiddenElements: true }),
    );
    expect(screen.queryByTestId('training-week-sheet')).toBeNull();
  });

  it('donne aux boutons de la feuille 44 px au moins', async () => {
    const sheet = await openWeek(4);

    for (const name of ['En parler avec Murphy', 'Fermer']) {
      expect(flatStyle(sheet.getByRole('button', { name })).minHeight).toBeGreaterThanOrEqual(
        MIN_TOUCH,
      );
    }
  });
});
