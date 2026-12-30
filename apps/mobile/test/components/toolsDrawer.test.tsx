import type { ListSummary } from '@murphy/shared';
import { act, render } from '@testing-library/react-native';
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { Animated, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import {
  dragCloses,
  TOOLS_DRAWER_WIDTH,
  ToolsMenu,
  toolsDragHandlers,
  type DragMotion,
} from '../../src/components/ToolsDrawer';
import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { notifyListsChanged } from '../../src/state/listsRefresh';
import { notifyRemindersChanged } from '../../src/state/remindersRefresh';
import { colors, MIN_TOUCH, radii } from '../../src/theme';
import { CONVERSATION_ID, json } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';
import { activeProgram, profile } from '../trainingFixtures';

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

const LIST_A: ListSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Courses',
  fixed: false,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
  todoCount: 2,
  itemCount: 4,
};
const LIST_B: ListSummary = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'À faire',
  fixed: true,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T11:00:00.000Z',
  todoCount: 3,
  itemCount: 5,
};

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
}

/** The rendered host node carrying this testID. */
function hostNode(testId: string): HostNode {
  const pending: unknown[] = [screen.toJSON()];
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
      continue;
    }
    if (node === null || typeof node !== 'object') continue;
    const host = node as HostNode;
    if (host.props['testID'] === testId) return host;
    pending.push(...(host.children ?? []));
  }
  throw new Error(`Aucun élément ${testId} dans l’arbre rendu`);
}

/** The first accessibility label of the subtree, in reading order. */
function firstLabel(node: HostNode): string | undefined {
  const label = node.props['accessibilityLabel'];
  if (typeof label === 'string') return label;
  for (const child of node.children ?? []) {
    if (typeof child === 'object') {
      const found = firstLabel(child);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

interface Setup {
  readLists: () => Promise<ListSummary[]>;
  onOpenLists: () => void;
  readTraining: () => Promise<string | null>;
  onOpenTraining: () => void;
  readReminders: () => Promise<string | null>;
  onOpenReminders: () => void;
  readRecipes: () => Promise<string | null>;
  onOpenRecipes: () => void;
  onOpenBriefing: () => void;
}

async function setup(
  read?: () => Promise<ListSummary[]>,
  readTraining?: () => Promise<string | null>,
  readReminders?: () => Promise<string | null>,
  readRecipes?: () => Promise<string | null>,
): Promise<Setup> {
  const props: Setup = {
    readLists: jest.fn(read ?? (() => Promise.resolve([LIST_A, LIST_B]))),
    onOpenLists: jest.fn(),
    readTraining: jest.fn(readTraining ?? (() => Promise.resolve('séance du jour'))),
    onOpenTraining: jest.fn(),
    readReminders: jest.fn(readReminders ?? (() => Promise.resolve('2 aujourd’hui'))),
    onOpenReminders: jest.fn(),
    readRecipes: jest.fn(readRecipes ?? (() => Promise.resolve('12 recettes'))),
    onOpenRecipes: jest.fn(),
    onOpenBriefing: jest.fn(),
  };
  await render(<ToolsMenu {...props} />);
  return props;
}

async function openDrawer(): Promise<void> {
  await fireEvent.press(screen.getByLabelText('Ouvrir les outils'));
}

function drawer() {
  return screen.getByTestId('tools-drawer');
}

/** The panel, which carries the drag gestures of the drawer. */
function panel() {
  return screen.getByTestId('tools-drawer-panel', { includeHiddenElements: true });
}

function entry() {
  return screen.getByRole('button', { name: /^Listes/ });
}

function remindersEntry() {
  return screen.getByRole('button', { name: /^Rappels/ });
}

function trainingEntry() {
  return screen.getByRole('button', { name: /^Entraînement/ });
}

function recipesEntry() {
  return screen.getByRole('button', { name: /^Cuisine/ });
}

function briefingEntry() {
  return screen.getByRole('button', { name: 'Briefing du jour' });
}

/**
 * Replays a drag of `dx` px on the panel: the handlers mapped by PanResponder rebuild the
 * gesture from the touch history carried by the events, so we hand them one — a single touch
 * sliding from x = 100 to x = 100 + dx.
 */
function dragPanel(dx: number): void {
  const panelNode = panel();
  const history = (previousPageX: number, currentPageX: number, stamp: number) => ({
    touchBank: [
      {
        touchActive: true,
        identifier: 1,
        startTimeStamp: 0,
        currentTimeStamp: stamp,
        previousPageX,
        currentPageX,
        previousPageY: 0,
        currentPageY: 0,
      },
    ],
    numberActiveTouches: 1,
    indexOfSingleActiveTouch: 0,
    mostRecentTimeStamp: stamp,
  });
  const grant = panelNode.props['onResponderGrant'] as (event: unknown) => boolean;
  grant({ touchHistory: history(100, 100, 10) });
  const move = panelNode.props['onResponderMove'] as (event: unknown) => void;
  move({ touchHistory: history(100, 100 + dx, 20) });
  const release = panelNode.props['onResponderRelease'] as (event: unknown) => void;
  release({});
}

describe('le menu des outils', () => {
  it('s’ouvre par son bouton, sur un tiroir intitulé « Outils »', async () => {
    await setup();
    expect(screen.queryByTestId('tools-drawer')).toBeNull();

    await openDrawer();

    expect(screen.getByText('Outils')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Outils' })).toBeOnTheScreen();
  });

  it('montre l’entrée « Listes » avec la somme des à faire de toutes les listes', async () => {
    await setup();
    await openDrawer();

    expect(entry()).toBeOnTheScreen();
    expect(screen.getByText('5 à faire')).toBeOnTheScreen();
  });

  it('dit le compteur sur l’étiquette de l’entrée « Listes »', async () => {
    await setup();
    await openDrawer();

    // Comme sur les lignes de la page Listes : le nom et le compte se disent ensemble.
    expect(entry().props['accessibilityLabel']).toBe('Listes, 5 à faire');
  });

  it('relit le compteur quand les listes ont pu bouger pendant que le tiroir est ouvert (#277)', async () => {
    let lists = [LIST_A];
    const { readLists } = await setup(() => Promise.resolve(lists));
    await openDrawer();
    expect(screen.getByText('2 à faire')).toBeOnTheScreen();

    // Une réponse de Murphy s'est terminée : ses outils ont pu toucher les listes.
    lists = [LIST_A, LIST_B];
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByText('5 à faire')).toBeOnTheScreen();
    });
    expect(readLists).toHaveBeenCalledTimes(2);
  });

  it('une lecture du compteur dépassée par une plus récente n’écrit rien (#277)', async () => {
    const answers: ((lists: (typeof LIST_A)[]) => void)[] = [];
    await setup(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );
    await openDrawer();
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    expect(answers).toHaveLength(2);

    // La lecture du signal répond d'abord, celle de l'ouverture ensuite, avec l'ancien total.
    await act(async () => {
      answers[1]?.([LIST_A, LIST_B]);
      await Promise.resolve();
    });
    await act(async () => {
      answers[0]?.([LIST_A]);
      await Promise.resolve();
    });

    expect(screen.getByText('5 à faire')).toBeOnTheScreen();
    expect(screen.queryByText('2 à faire')).toBeNull();
  });

  it('laisse la place à la barre d’état et à la barre de gestes dans le panneau', async () => {
    await setup();
    await openDrawer();

    expect(flatStyle(panel())).toMatchObject({
      paddingTop: INSETS.top + 16,
      paddingBottom: INSETS.bottom,
    });
  });

  it('pousse le compteur à droite du nom, comme dans la maquette', async () => {
    await setup();
    await openDrawer();

    expect(flatStyle(screen.getByText('Listes'))).toMatchObject({ flexGrow: 1 });
  });

  it('glisse depuis la droite plutôt que d’apparaître en fondu', async () => {
    await setup();

    await openDrawer();

    // Le voile fond toujours, mais le Modal lui-même n'anime plus rien : le panneau glisse.
    expect(drawer().props['animationType']).toBe('none');
    await waitFor(() => {
      const style = StyleSheet.flatten(panel().props['style'] as StyleProp<ViewStyle>) ?? {};
      expect(style.transform).toEqual([{ translateX: 0 }]);
    });
  });

  it('affiche le panneau à droite, ses coins arrondis vers l’écran', async () => {
    await setup();
    await openDrawer();

    // Le panneau est le premier enfant (ordre de lecture), et le voile le pousse à droite :
    // `column-reverse` pour le panneau du bas, `row-reverse` ici.
    expect(flatStyle(screen.getByTestId('tools-drawer-veil'))).toMatchObject({
      flexDirection: 'row-reverse',
    });
    // Les coins arrondis sont du côté de l'écran, le bord droit colle au bord du téléphone.
    expect(flatStyle(panel())).toMatchObject({
      borderTopLeftRadius: radii.drawer,
      borderBottomLeftRadius: radii.drawer,
    });
  });

  it('commence son glissement hors écran, à droite, avant d’arriver à sa place', async () => {
    // La valeur de départ, captée à la création des valeurs animées : les images de l'animation
    // ne sont pas rejouables ici, la valeur initiale seule est sûre.
    const real = Animated.Value;
    const started: number[] = [];
    const spy = jest.spyOn(Animated, 'Value').mockImplementation((value: number) => {
      started.push(value);
      return new real(value);
    });
    try {
      await setup();
      await openDrawer();
    } finally {
      spy.mockRestore();
    }

    // Le panneau part de la largeur du tiroir (hors écran, à droite), pas de sa place :
    // sinon il « glisse » depuis le milieu de l'écran.
    expect(started).toContain(TOOLS_DRAWER_WIDTH);
  });

  it('lit le panneau avant la zone « Fermer »', async () => {
    await setup();
    await openDrawer();

    const children = (hostNode('tools-drawer-veil').children ?? []).filter(
      (child): child is HostNode => typeof child === 'object',
    );
    expect(children[0]?.props['testID']).toBe('tools-drawer-panel');
    expect(children[children.length - 1]?.props['accessibilityLabel']).toBe(
      'Fermer le menu des outils',
    );
  });

  it('relit les listes à chaque ouverture', async () => {
    const { readLists } = await setup();
    await openDrawer();
    expect(readLists).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByLabelText('Fermer les outils'));
    await waitFor(() => {
      expect(screen.queryByTestId('tools-drawer')).toBeNull();
    });
    await openDrawer();

    expect(readLists).toHaveBeenCalledTimes(2);
  });

  it('sans aucune liste, annonce « 0 à faire »', async () => {
    await setup(() => Promise.resolve([]));
    await openDrawer();

    expect(screen.getByText('0 à faire')).toBeOnTheScreen();
  });

  it('garde l’entrée « Listes » ouvrable quand la lecture échoue, et dit l’échec', async () => {
    await setup(() => Promise.reject(new Error('coupé')));
    await openDrawer();

    expect(entry()).toBeOnTheScreen();
    expect(screen.queryByText(/à faire/)).toBeNull();
    expect(
      screen.getByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
  });

  it('l’entrée « Listes » ferme le tiroir et ouvre la page des listes', async () => {
    const { onOpenLists } = await setup();
    await openDrawer();

    await fireEvent.press(entry());

    expect(onOpenLists).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('tools-drawer')).toBeNull();
  });

  it('montre l’entrée « Entraînement » sous « Listes », avec son compteur (#328)', async () => {
    await setup();
    await openDrawer();

    const training = trainingEntry();
    expect(training).toBeOnTheScreen();
    expect(screen.getByText('séance du jour')).toBeOnTheScreen();
    // Le nom et le compteur se disent ensemble, comme pour « Listes ».
    expect(training.props['accessibilityLabel']).toBe('Entraînement, séance du jour');
    // Sous « Listes », comme dans la maquette, avec une zone tactile d'au moins 44 px.
    const labels = screen
      .getAllByRole('button')
      .map((button) => button.props['accessibilityLabel'] as unknown);
    expect(labels.indexOf('Entraînement, séance du jour')).toBeGreaterThan(
      labels.indexOf('Listes, 5 à faire'),
    );
    expect(flatStyle(training)).toMatchObject({ minHeight: MIN_TOUCH });
  });

  it('pose l’haltère de Lucide sur l’entrée « Entraînement »', async () => {
    await setup();
    await openDrawer();

    expect(screen.getByTestId('tools-training-icon', { includeHiddenElements: true })).toBeTruthy();
  });

  it('laisse l’entrée « Entraînement » sans compteur sans programme', async () => {
    await setup(undefined, () => Promise.resolve(null));
    await openDrawer();

    expect(trainingEntry().props['accessibilityLabel']).toBe('Entraînement');
  });

  it('laisse l’entrée « Entraînement » sans compteur ni message quand sa lecture échoue', async () => {
    await setup(undefined, () => Promise.reject(new Error('coupé')));
    await openDrawer();

    expect(trainingEntry().props['accessibilityLabel']).toBe('Entraînement');
    // La page Entraînement dit l'échec elle-même : le tiroir ne le répète pas sous les listes.
    expect(screen.queryByText('Murphy fait dodo : impossible de joindre le serveur.')).toBeNull();
  });

  it('relit le compteur de l’entraînement à chaque ouverture', async () => {
    const { readTraining } = await setup();
    await openDrawer();
    await fireEvent.press(screen.getByLabelText('Fermer les outils'));
    await waitFor(() => {
      expect(screen.queryByTestId('tools-drawer')).toBeNull();
    });
    await openDrawer();

    expect(readTraining).toHaveBeenCalledTimes(2);
  });

  it('relit le compteur de l’entraînement quand une réponse de Murphy s’est terminée', async () => {
    let label = 'séance du jour';
    const { readTraining } = await setup(undefined, () => Promise.resolve(label));
    await openDrawer();
    expect(screen.getByText('séance du jour')).toBeOnTheScreen();

    // Murphy vient de noter la séance comme faite.
    label = 'repos';
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('repos')).toBeOnTheScreen();
    });
    expect(readTraining).toHaveBeenCalledTimes(2);
  });

  it('une lecture de l’entraînement dépassée par une plus récente n’écrit rien', async () => {
    const answers: ((label: string | null) => void)[] = [];
    await setup(
      undefined,
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );
    await openDrawer();
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    expect(answers).toHaveLength(2);

    await act(async () => {
      answers[1]?.('repos');
      await Promise.resolve();
    });
    await act(async () => {
      answers[0]?.('séance du jour');
      await Promise.resolve();
    });

    expect(screen.getByText('repos')).toBeOnTheScreen();
    expect(screen.queryByText('séance du jour')).toBeNull();
  });

  it('une lecture de l’entraînement qui répond après la fermeture n’écrit rien', async () => {
    let answer: ((label: string | null) => void) | undefined;
    await setup(undefined, () => new Promise((resolve) => (answer = resolve)));
    await openDrawer();
    await fireEvent.press(screen.getByLabelText('Fermer les outils'));
    await waitFor(() => {
      expect(screen.queryByTestId('tools-drawer')).toBeNull();
    });

    await act(async () => {
      answer?.('repos');
      await Promise.resolve();
    });

    expect(screen.queryByText('repos')).toBeNull();
  });

  it('montre l’entrée « Rappels » entre « Listes » et « Entraînement », avec les rappels du jour (#282)', async () => {
    await setup();
    await openDrawer();

    const reminders = remindersEntry();
    expect(screen.getByText('2 aujourd’hui')).toBeOnTheScreen();
    expect(reminders.props['accessibilityLabel']).toBe('Rappels, 2 aujourd’hui');
    const labels = screen
      .getAllByRole('button')
      .map((button) => button.props['accessibilityLabel'] as unknown);
    expect(labels.indexOf('Rappels, 2 aujourd’hui')).toBeGreaterThan(
      labels.indexOf('Listes, 5 à faire'),
    );
    expect(labels.indexOf('Rappels, 2 aujourd’hui')).toBeLessThan(
      labels.indexOf('Entraînement, séance du jour'),
    );
    expect(flatStyle(reminders)).toMatchObject({ minHeight: MIN_TOUCH });
    expect(
      screen.getByTestId('tools-reminders-icon', { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it('laisse l’entrée « Rappels » sans compteur sans rappel du jour', async () => {
    await setup(undefined, undefined, () => Promise.resolve(null));
    await openDrawer();
    expect(remindersEntry().props['accessibilityLabel']).toBe('Rappels');
  });

  it('laisse l’entrée « Rappels » sans compteur quand sa lecture échoue', async () => {
    await setup(undefined, undefined, () => Promise.reject(new Error('coupé')));
    await openDrawer();
    expect(remindersEntry().props['accessibilityLabel']).toBe('Rappels');
  });

  it('relit les rappels du jour quand une réponse de Murphy s’est terminée', async () => {
    let label: string | null = null;
    const { readReminders } = await setup(undefined, undefined, () => Promise.resolve(label));
    await openDrawer();

    label = '1 aujourd’hui';
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('1 aujourd’hui')).toBeOnTheScreen();
    });
    expect(readReminders).toHaveBeenCalledTimes(2);
  });

  it('relit les rappels du jour quand une réponse de Murphy a touché aux rappels (#283)', async () => {
    let label: string | null = null;
    const { readReminders } = await setup(undefined, undefined, () => Promise.resolve(label));
    await openDrawer();

    label = '1 aujourd’hui';
    await act(async () => {
      notifyRemindersChanged();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('1 aujourd’hui')).toBeOnTheScreen();
    });
    expect(readReminders).toHaveBeenCalledTimes(2);
  });

  it('montre « Briefing du jour » en tête des entrées, sans compteur (#386)', async () => {
    await setup();
    await openDrawer();

    const briefing = briefingEntry();
    expect(screen.getByText('Briefing du jour')).toBeOnTheScreen();
    // En tête, au-dessus de « Listes », comme dans la maquette.
    const labels = screen
      .getAllByRole('button')
      .map((button) => button.props['accessibilityLabel'] as unknown);
    const entries = labels.filter(
      (label) => label !== 'Ouvrir les outils' && label !== 'Fermer les outils',
    );
    expect(entries.indexOf('Briefing du jour')).toBe(0);
    expect(entries.indexOf('Listes, 5 à faire')).toBe(1);
    expect(flatStyle(briefing)).toMatchObject({ minHeight: MIN_TOUCH });
    expect(screen.getByTestId('tools-briefing-icon', { includeHiddenElements: true })).toBeTruthy();
  });

  it('l’entrée « Briefing du jour » ferme le tiroir et ouvre le briefing du jour (#386)', async () => {
    const { onOpenBriefing } = await setup();
    await openDrawer();

    await fireEvent.press(briefingEntry());

    expect(onOpenBriefing).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('tools-drawer')).toBeNull();
  });

  it('l’entrée « Rappels » ferme le tiroir et ouvre la page Rappels', async () => {
    const { onOpenReminders } = await setup();
    await openDrawer();

    await fireEvent.press(remindersEntry());

    expect(onOpenReminders).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('tools-drawer')).toBeNull();
  });

  it('montre l’entrée « Cuisine » sous « Entraînement », avec le nombre de recettes (#586)', async () => {
    await setup();
    await openDrawer();

    const recipes = recipesEntry();
    expect(screen.getByText('12 recettes')).toBeOnTheScreen();
    expect(recipes.props['accessibilityLabel']).toBe('Cuisine, 12 recettes');
    const labels = screen
      .getAllByRole('button')
      .map((button) => button.props['accessibilityLabel'] as unknown);
    expect(labels.indexOf('Cuisine, 12 recettes')).toBeGreaterThan(
      labels.indexOf('Entraînement, séance du jour'),
    );
    expect(flatStyle(recipes)).toMatchObject({ minHeight: MIN_TOUCH });
  });

  it('un compteur long (« ce soir : … ») tient sur une ligne sans écraser le nom de l’entrée (#600)', async () => {
    await setup(undefined, undefined, undefined, () =>
      Promise.resolve('ce soir : restes de Soupe de semaine'),
    );
    await openDrawer();

    const count = screen.getByText('ce soir : restes de Soupe de semaine');
    expect(count.props['numberOfLines']).toBe(1);
    expect(flatStyle(count)).toMatchObject({ flexShrink: 1 });
    expect(flatStyle(screen.getByText('Cuisine'))).toMatchObject({ flexShrink: 0 });
  });

  it('pose la toque de Lucide sur l’entrée « Cuisine »', async () => {
    await setup();
    await openDrawer();

    expect(screen.getByTestId('tools-recipes-icon', { includeHiddenElements: true })).toBeTruthy();
  });

  it('laisse l’entrée « Cuisine » sans compteur ni message quand sa lecture échoue', async () => {
    await setup(undefined, undefined, undefined, () => Promise.reject(new Error('coupé')));
    await openDrawer();

    expect(recipesEntry().props['accessibilityLabel']).toBe('Cuisine');
    expect(screen.queryByText('Murphy fait dodo : impossible de joindre le serveur.')).toBeNull();
  });

  it('relit le nombre de recettes quand une réponse de Murphy s’est terminée', async () => {
    let label = '12 recettes';
    const { readRecipes } = await setup(undefined, undefined, undefined, () =>
      Promise.resolve(label),
    );
    await openDrawer();
    expect(screen.getByText('12 recettes')).toBeOnTheScreen();

    // Murphy vient de garder une recette.
    label = '13 recettes';
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText('13 recettes')).toBeOnTheScreen();
    });
    expect(readRecipes).toHaveBeenCalledTimes(2);
  });

  it('l’entrée « Cuisine » ferme le tiroir et ouvre la page Cuisine', async () => {
    const { onOpenRecipes } = await setup();
    await openDrawer();

    await fireEvent.press(recipesEntry());

    expect(onOpenRecipes).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('tools-drawer')).toBeNull();
  });

  it('l’entrée « Entraînement » ferme le tiroir et ouvre la page Entraînement', async () => {
    const { onOpenTraining } = await setup();
    await openDrawer();

    await fireEvent.press(trainingEntry());

    expect(onOpenTraining).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('tools-drawer')).toBeNull();
  });

  it('se ferme par la croix, en glissant', async () => {
    await setup();
    await openDrawer();

    await fireEvent.press(screen.getByLabelText('Fermer les outils'));

    await waitFor(() => {
      expect(screen.queryByTestId('tools-drawer')).toBeNull();
    });
  });

  it('se ferme en touchant à côté, en glissant', async () => {
    await setup();
    await openDrawer();

    await fireEvent.press(
      screen.getByTestId('tools-drawer-backdrop', { includeHiddenElements: true }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId('tools-drawer')).toBeNull();
    });
  });

  it('se ferme au retour d’Android, en glissant', async () => {
    await setup();
    await openDrawer();

    await fireEvent(drawer(), 'requestClose');

    await waitFor(() => {
      expect(screen.queryByTestId('tools-drawer')).toBeNull();
    });
  });

  it('se ferme en fondu après un glissement franc, comme les autres fermetures', async () => {
    const timing = jest.spyOn(Animated, 'timing');
    await setup();
    await openDrawer();

    // Le voile est la valeur animée qui a fondu vers 1 à l'ouverture.
    const openings = timing.mock.calls.filter(([, config]) => config.toValue === 1);
    expect(openings).not.toHaveLength(0);
    const veil = openings[0]?.[0];

    // Un glissement franc vers la droite : la fermeture fond le voile, comme la croix ou
    // le toucher à côté, au lieu de fermer d'un coup sec.
    dragPanel(200);
    await waitFor(() => {
      expect(screen.queryByTestId('tools-drawer')).toBeNull();
    });
    expect(
      timing.mock.calls.some(([value, config]) => value === veil && config.toValue === 0),
    ).toBe(true);
  });

  it('suit le doigt du glissement, et se ferme quand le glissement va assez loin', async () => {
    await setup();
    await openDrawer();

    // Le panneau porte les gestionnaires du glissement ; la suite du geste est testée plus bas,
    // sur les gestionnaires eux-mêmes (l'état du répondeur natif n'est pas rejouable ici).
    expect(panel()).toHaveProp('onMoveShouldSetResponder');
    expect(panel()).toHaveProp('onResponderRelease');
  });

  it('donne au bouton et à l’entrée des zones tactiles d’au moins 44 px', async () => {
    await setup();
    await openDrawer();

    expect(flatStyle(screen.getByLabelText('Ouvrir les outils'))).toMatchObject({
      minWidth: MIN_TOUCH,
      minHeight: MIN_TOUCH,
    });
    expect(flatStyle(entry())).toMatchObject({ minHeight: MIN_TOUCH });
    expect(flatStyle(screen.getByLabelText('Fermer les outils'))).toMatchObject({
      minWidth: MIN_TOUCH,
      minHeight: MIN_TOUCH,
    });
  });

  it('laisse l’écran derrière le voile sombre du thème', async () => {
    await setup();
    await openDrawer();

    expect(flatStyle(screen.getByTestId('tools-drawer-veil'))).toMatchObject({
      backgroundColor: colors.backdrop,
    });
  });
});

describe('la décision de fermeture par glissement', () => {
  it('ferme un glissement franc vers la droite', () => {
    expect(dragCloses(150, 4, 280)).toBe(true);
  });

  it('garde un glissement court, un vertical, ou un vers la gauche', () => {
    expect(dragCloses(40, 0, 280)).toBe(false);
    expect(dragCloses(120, 120, 280)).toBe(false);
    expect(dragCloses(-80, 0, 280)).toBe(false);
  });
});

describe('les gestionnaires du glissement', () => {
  /** A motion driven by hand: it remembers where the panel was put, and arrives at once. */
  function fakeMotion() {
    const calls: { value: number; gone: number[] } = { value: 0, gone: [] };
    const motion: DragMotion = {
      setValue: (x) => {
        calls.value = x;
      },
      go: (x, done) => {
        calls.gone.push(x);
        done?.();
      },
    };
    return { motion, calls };
  }

  function handlers(motion: DragMotion, onClose: () => void) {
    return toolsDragHandlers(motion, onClose);
  }

  it('suit le doigt vers la droite, jamais vers la gauche', () => {
    const { motion, calls } = fakeMotion();
    const h = handlers(motion, jest.fn());

    h.onPanResponderMove({}, { dx: 60 });
    expect(calls.value).toBe(60);

    h.onPanResponderMove({}, { dx: -20 });
    expect(calls.value).toBe(0);
  });

  it('confie la fermeture au tiroir quand le glissement va assez loin à droite', () => {
    const { motion, calls } = fakeMotion();
    const onClose = jest.fn();
    const h = handlers(motion, onClose);

    h.onPanResponderRelease({}, { dx: 200, dy: 2 });

    expect(onClose).toHaveBeenCalledTimes(1);
    // C'est le tiroir qui anime sa sortie (voile fondu, panneau repoussé) : les gestionnaires
    // ne glissent rien eux-mêmes.
    expect(calls.gone).toEqual([]);
  });

  it('reste ouvert, et revient en place, quand le glissement ne va pas assez loin', () => {
    const { motion, calls } = fakeMotion();
    const onClose = jest.fn();
    const h = handlers(motion, onClose);

    h.onPanResponderRelease({}, { dx: 30, dy: 2 });

    expect(calls.gone).toEqual([0]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ne prend le relais que pour un vrai glissement latéral', () => {
    const { motion } = fakeMotion();
    const h = handlers(motion, jest.fn());

    expect(h.onMoveShouldSetPanResponder({}, { dx: 30, dy: 2 })).toBe(true);
    expect(h.onMoveShouldSetPanResponder({}, { dx: 2, dy: 30 })).toBe(false);
    expect(h.onMoveShouldSetPanResponder({}, { dx: 2, dy: 2 })).toBe(false);
  });
});

describe('le bouton des outils dans les écrans de discussion', () => {
  beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

  beforeEach(() => {
    resetSecureStore();
    seedSettings();
    fetchMock.mockReset();
    useSettingsStore.setState({ settings: undefined });
  });

  /** The app, on the screen of `url`, with a server that answers the usual reads. */
  async function openApp(url: string): Promise<void> {
    fetchMock.mockImplementation((input) => {
      const path = (input as string).slice(TEST_SETTINGS.serverUrl.length);
      // Sans conversation, l'accueil reste sur place : la règle d'ouverture enverrait ailleurs.
      if (path === '/conversations') return Promise.resolve(json({ conversations: [] }));
      if (path.endsWith('/messages')) return Promise.resolve(json({ messages: [] }));
      return Promise.resolve(json({ lists: [LIST_A] }));
    });
    await renderRouter('./src/app', { initialUrl: url });
    await screen.findByTestId(url === '/' ? 'home-screen' : 'chat-screen');
  }

  it('l’accueil porte le bouton des outils', async () => {
    await openApp('/');

    expect(screen.getByLabelText('Ouvrir les outils')).toBeOnTheScreen();
  });

  it('l’en-tête de l’accueil pousse le bouton des outils à droite', async () => {
    await openApp('/');

    // Comme sur la discussion : le bouton ferme la marche, à l'opposé du menu de côté.
    const header = hostNode('home-header');
    expect(StyleSheet.flatten(header.props['style'] as StyleProp<ViewStyle>)).toMatchObject({
      justifyContent: 'space-between',
    });
    const children = (header.children ?? []).filter(
      (child): child is HostNode => typeof child === 'object',
    );
    const last = children[children.length - 1];
    if (last === undefined) throw new Error('En-tête vide');
    expect(firstLabel(last)).toBe('Ouvrir les outils');
  });

  it('l’en-tête de la discussion aussi finit par le bouton des outils', async () => {
    await openApp(`/c/${CONVERSATION_ID}`);

    const children = (hostNode('chat-header').children ?? []).filter(
      (child): child is HostNode => typeof child === 'object',
    );
    const last = children[children.length - 1];
    if (last === undefined) throw new Error('En-tête vide');
    expect(firstLabel(last)).toBe('Ouvrir les outils');
  });

  it('la discussion porte le bouton des outils', async () => {
    await openApp(`/c/${CONVERSATION_ID}`);

    expect(screen.getByLabelText('Ouvrir les outils')).toBeOnTheScreen();
  });

  it('l’ouverture du tiroir lit le programme et le profil de l’entraînement (#328)', async () => {
    await openApp(`/c/${CONVERSATION_ID}`);
    fetchMock.mockImplementation((input) => {
      const path = (input as string).slice(BASE.length);
      if (path === '/training/program') return Promise.resolve(json(activeProgram));
      if (path === '/training/profile') return Promise.resolve(json({ profile }));
      return Promise.resolve(json({ lists: [LIST_A] }));
    });
    // Le serveur est au mercredi 30 décembre, jour de la salle ; le téléphone, déjà au jeudi 31 :
    // le compteur suit le jour du serveur.
    jest.setSystemTime(new Date('2026-12-30T22:00:00Z'));

    await fireEvent.press(screen.getByLabelText('Ouvrir les outils'));

    expect(
      await screen.findByRole('button', { name: 'Entraînement, séance du jour' }),
    ).toBeOnTheScreen();
  });

  it('un profil illisible n’empêche pas le compteur de l’entraînement', async () => {
    await openApp(`/c/${CONVERSATION_ID}`);
    fetchMock.mockImplementation((input) => {
      const path = (input as string).slice(BASE.length);
      // Dimanche 3 janvier 2027 à 19 h 30 sur le serveur : sans profil lisible, pas de bilan.
      if (path === '/training/program') {
        return Promise.resolve(json({ ...activeProgram, today: '2027-01-03', time: '19:30' }));
      }
      if (path === '/training/profile') return Promise.resolve(json({ profil: null }));
      return Promise.resolve(json({ lists: [LIST_A] }));
    });

    await fireEvent.press(screen.getByLabelText('Ouvrir les outils'));

    expect(await screen.findByRole('button', { name: 'Entraînement, repos' })).toBeOnTheScreen();
  });

  it('l’ouverture du tiroir depuis la discussion relit les listes du serveur', async () => {
    await openApp(`/c/${CONVERSATION_ID}`);
    fetchMock.mockClear();

    await fireEvent.press(screen.getByLabelText('Ouvrir les outils'));

    expect(screen.getByText('2 à faire')).toBeOnTheScreen();
    expect(fetchMock.mock.calls.map((call) => (call[0] as string).slice(BASE.length))).toContain(
      '/lists',
    );
  });
});
