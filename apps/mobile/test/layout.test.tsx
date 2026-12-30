import { useFonts } from 'expo-font';
import { act, renderRouter, screen } from 'expo-router/testing-library';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useState } from 'react';
import {
  AccessibilityInfo,
  Alert,
  AppState,
  StyleSheet,
  type AppStateStatus,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { fetch as appFetch } from '../src/api/fetch';
import { fontMap } from '../src/fonts';
import { respondDeps } from '../src/reminders/app';
import { useSettingsStore } from '../src/settings/store';
import { chatOutbox } from '../src/state/chatOutbox';
import { useConversationStore } from '../src/state/conversations';
import { useMessageStore } from '../src/state/messages';
import { useVoiceStore } from '../src/state/voice';
import { colors, fontFamily } from '../src/theme';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from './preloadRoutes';
import { CONVERSATION_ID } from './fakeServer';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from './secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('./secureStore')>('./secureStore').nativeSecureStoreMock,
);
// L'accueil ouvre une conversation : aucune requête ne part vers un vrai serveur, qui reste
// injoignable. Une requête sans réponse resterait partagée par les lectures de la liste des tests
// suivants (`refreshList`).
const offline = () => Promise.reject(new TypeError('Network request failed'));
jest.mock('../src/api/fetch', () => ({ fetch: jest.fn(() => offline()) }));

jest.mock('expo-font', () => ({
  ...jest.requireActual<object>('expo-font'),
  useFonts: jest.fn(),
}));
jest.mock('expo-splash-screen', () => ({
  setOptions: jest.fn(),
  preventAutoHideAsync: jest.fn(() => Promise.resolve(true)),
  hide: jest.fn(),
}));
jest.mock('expo-system-ui', () => ({
  setBackgroundColorAsync: jest.fn(() => Promise.resolve()),
}));
// Only the component is replaced: the side menu's screens use the rest of the module.
jest.mock('expo-status-bar', () => ({
  ...jest.requireActual<object>('expo-status-bar'),
  StatusBar: jest.fn(() => null),
}));

const mockedUseFonts = jest.mocked(useFonts);

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
}

/** Props du premier élément natif de ce type dans l'arbre rendu. */
function findHostProps(tree: unknown, type: string): Record<string, unknown> {
  const pending = [tree];
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
    } else if (node !== null && typeof node === 'object') {
      const host = node as HostNode;
      if (host.type === type) return host.props;
      pending.push(...(host.children ?? []));
    }
  }
  throw new Error(`Aucun élément ${type} dans l’arbre rendu`);
}

/** Vrai si rien n'est rendu : pas d'arbre, ou une racine sans enfant. */
function isEmptyTree(tree: unknown): boolean {
  if (tree === null) return true;
  if (Array.isArray(tree)) return tree.every(isEmptyTree);
  const { children } = tree as HostNode;
  return children === undefined || children === null || children.length === 0;
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

describe('layout racine', () => {
  beforeEach(() => {
    // Réglages complets : l'appli s'ouvre sur l'accueil, pas sur les Réglages.
    resetSecureStore();
    seedSettings();
    useSettingsStore.setState({ settings: undefined });
  });

  beforeEach(() => {
    mockedUseFonts.mockReset();
    jest.mocked(SplashScreen.hide).mockClear();
  });

  it('garde l’écran de démarrage dès le chargement du module, avant le premier rendu', async () => {
    mockedUseFonts.mockReturnValue([true, null]);

    await renderRouter('./src/app');

    const preventOrder = jest.mocked(SplashScreen.preventAutoHideAsync).mock.invocationCallOrder[0];
    const useFontsOrder = mockedUseFonts.mock.invocationCallOrder[0];
    expect(preventOrder).toBeDefined();
    expect(useFontsOrder).toBeDefined();
    expect(preventOrder ?? Infinity).toBeLessThan(useFontsOrder ?? -Infinity);
  });

  it('charge Plus Jakarta Sans de 400 à 800 sous les noms du thème', async () => {
    mockedUseFonts.mockReturnValue([true, null]);

    await renderRouter('./src/app');

    expect(mockedUseFonts.mock.calls[0]?.[0]).toBe(fontMap);
  });

  it('ne rend rien et garde l’écran de démarrage tant que la police n’est pas chargée', async () => {
    mockedUseFonts.mockReturnValue([false, null]);

    await renderRouter('./src/app');

    expect(isEmptyTree(screen.toJSON())).toBe(true);
    expect(SplashScreen.hide).not.toHaveBeenCalled();
  });

  it('ne rend rien et garde l’écran de démarrage tant que les réglages ne sont pas lus', async () => {
    mockedUseFonts.mockReturnValue([true, null]);
    const { load } = useSettingsStore.getState();
    useSettingsStore.setState({ load: () => undefined });
    try {
      await renderRouter('./src/app');
      expect(screen.queryByTestId('home-screen')).toBeNull();
      expect(SplashScreen.hide).not.toHaveBeenCalled();

      await act(() => {
        load();
      });

      expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
      expect(SplashScreen.hide).toHaveBeenCalled();
    } finally {
      useSettingsStore.setState({ load });
    }
  });

  it('rend ses enfants et cache l’écran de démarrage une fois la police chargée', async () => {
    let finishLoading = (): void => {
      throw new Error('useFonts n’a pas été appelé');
    };
    mockedUseFonts.mockImplementation(() => {
      const [loaded, setLoaded] = useState(false);
      finishLoading = () => {
        setLoaded(true);
      };
      return [loaded, null];
    });
    await renderRouter('./src/app');
    expect(screen.queryByTestId('home-screen')).toBeNull();
    expect(SplashScreen.hide).not.toHaveBeenCalled();

    await act(() => {
      finishLoading();
    });

    expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
    expect(SplashScreen.hide).toHaveBeenCalled();
  });

  it('aligne la notification du bilan de la semaine dès les réglages lus (#336)', async () => {
    mockedUseFonts.mockReturnValue([true, null]);
    jest.mocked(appFetch).mockClear();
    await renderRouter('./src/app');
    const paths = jest
      .mocked(appFetch)
      .mock.calls.map(([input]) => new URL(input as string).pathname);
    expect(paths).toEqual(expect.arrayContaining(['/training/program', '/training/profile']));

    // Le toucher du bilan est branché sur le tour lancé par l'appli : hors ligne, il le dit.
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await act(() => respondDeps().openWeekReview?.());
    expect(alert).toHaveBeenCalledWith('Bilan de la semaine', expect.any(String));
    const turn = jest
      .mocked(appFetch)
      .mock.calls.map(([input]) => new URL(input as string).pathname)
      .filter((path) => path === '/training/conversation');
    expect(turn).toHaveLength(1);
    alert.mockRestore();
  });

  it('branche le toucher du briefing du matin sur son ouverture (#386)', async () => {
    mockedUseFonts.mockReturnValue([true, null]);
    await renderRouter('./src/app');
    jest.mocked(appFetch).mockClear();

    // Hors ligne, l'ouverture demande la discussion du jour, puis dit l'échec.
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await act(() => respondDeps().openBriefing?.());
    expect(alert).toHaveBeenCalledWith('Briefing du matin', expect.any(String));
    const paths = jest
      .mocked(appFetch)
      .mock.calls.map(([input]) => new URL(input as string).pathname)
      .filter((path) => path === '/briefing/conversation');
    expect(paths).toHaveLength(1);
    alert.mockRestore();
  });

  it('branche le toucher des mails importants sur l’ouverture du lot (#443)', async () => {
    mockedUseFonts.mockReturnValue([true, null]);
    await renderRouter('./src/app');
    jest.mocked(appFetch).mockClear();

    // Hors ligne, l'ouverture demande la discussion du lot, puis dit l'échec.
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await act(() => respondDeps().openMailAlerts?.('8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70'));
    expect(alert).toHaveBeenCalledWith('Mails importants', expect.any(String));
    const paths = jest
      .mocked(appFetch)
      .mock.calls.map(([input]) => new URL(input as string).pathname)
      .filter(
        (path) => path === '/mail/alerts/batches/8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70/conversation',
      );
    expect(paths).toHaveLength(1);
    alert.mockRestore();
  });

  it('rend quand même l’appli, avec la police du système, si la police ne se charge pas', async () => {
    mockedUseFonts.mockReturnValue([false, new Error('police introuvable')]);

    await renderRouter('./src/app');

    expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
    expect(SplashScreen.hide).toHaveBeenCalled();
  });

  it('peint la pile d’écrans et ses en-têtes aux couleurs du thème sombre', async () => {
    mockedUseFonts.mockReturnValue([true, null]);

    await renderRouter('./src/app');

    const tree = screen.toJSON();
    expect(findHostProps(tree, 'RNSScreenStack')).toMatchObject({
      nativeContainerBackgroundColor: colors.background,
    });
    expect(findHostProps(tree, 'RNSScreenStackHeaderConfig')).toMatchObject({
      backgroundColor: colors.background,
      color: colors.textStrong,
      titleColor: colors.textStrong,
      titleFontFamily: fontFamily.semiBold,
    });
    expect(
      StyleSheet.flatten(
        findHostProps(tree, 'RNSScreenContentWrapper')['style'] as StyleProp<ViewStyle>,
      ),
    ).toMatchObject({ backgroundColor: colors.background });
  });

  it('ouvre les Réglages pour un code refusé avant l’affichage des écrans, une fois affichés', async () => {
    useConversationStore.setState({
      conversations: [],
      loaded: false,
      error: null,
      redirect: null,
    });
    jest
      .mocked(appFetch)
      .mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: 'unauthorized', message: "Code d'accès incorrect." } }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          ),
        ),
      );
    let finishLoading = (): void => {
      throw new Error('useFonts n’a pas été appelé');
    };
    mockedUseFonts.mockImplementation(() => {
      const [loaded, setLoaded] = useState(false);
      finishLoading = () => {
        setLoaded(true);
      };
      return [loaded, null];
    });
    await renderRouter('./src/app');
    // La liste des conversations a été refusée pendant le chargement de la police.
    expect(useConversationStore.getState().redirect).toEqual({ kind: 'unauthorized' });

    await act(() => {
      finishLoading();
    });

    expect(screen).toHavePathname('/settings');
    expect(screen.getByText("Code d'accès incorrect.")).toBeOnTheScreen();
    expect(useConversationStore.getState().redirect).toBeNull();
    // Les autres tests gardent un serveur injoignable.
    jest.mocked(appFetch).mockImplementation(offline);
  });

  it('passe le fond de la vue racine en noir et les icônes de la barre d’état en clair', async () => {
    mockedUseFonts.mockReturnValue([true, null]);

    await renderRouter('./src/app');

    expect(SystemUI.setBackgroundColorAsync).toHaveBeenCalledWith(colors.background);
    expect(jest.mocked(StatusBar).mock.calls[0]?.[0]).toMatchObject({ style: 'light' });
  });

  describe('écran de démarrage dessiné par l’appli', () => {
    const isReduceMotionEnabled = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');
    // Les événements d'AppState, drivés à la main par le test du retour depuis l'arrière-plan ;
    // l'implémentation réelle n'a pas d'abonnement utilisable sous Jest.
    const changes: ((state: AppStateStatus) => void)[] = [];
    const appStateEvents = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((type, handler) => {
        if (type === 'change') changes.push(handler);
        return { remove: jest.fn() };
      });

    beforeEach(() => {
      isReduceMotionEnabled.mockResolvedValue(false);
      changes.length = 0;
    });

    afterAll(() => {
      appStateEvents.mockRestore();
    });

    it('recouvre l’accueil une fois l’appli prête, joue le clin d’œil, puis le révèle', async () => {
      mockedUseFonts.mockReturnValue([true, null]);

      await renderRouter('./src/app');

      // L'écran dessiné recouvre l'appli, déjà prête derrière, et remplace le natif sans couture.
      expect(
        screen.getByTestId('startup-splash', { includeHiddenElements: true }),
      ).toBeOnTheScreen();
      expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
      expect(jest.mocked(SplashScreen.hide)).toHaveBeenCalled();

      await act(() => {
        jest.advanceTimersByTime(1000);
      });

      expect(screen.queryByTestId('startup-splash', { includeHiddenElements: true })).toBeNull();
      expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
    });

    it('ne revient pas au retour depuis l’arrière-plan : le clin d’œil ne joue qu’au lancement', async () => {
      mockedUseFonts.mockReturnValue([true, null]);
      // Une preuve que le retour au premier plan a vraiment traversé les écouteurs de l'appli :
      // le suivi d'action en arrière-plan a repris, signe que le chemin complet a été pris.
      const resumeActionWatch = jest.spyOn(useMessageStore.getState(), 'resumeActionWatch');
      try {
        await renderRouter('./src/app');
        await act(() => {
          jest.advanceTimersByTime(1000);
        });
        expect(screen.queryByTestId('startup-splash', { includeHiddenElements: true })).toBeNull();

        // Un vrai aller-retour : l'appli passe en arrière-plan, puis revient au premier plan.
        await act(() => {
          for (const change of changes) change('background');
        });
        await act(() => {
          for (const change of changes) change('active');
        });

        expect(resumeActionWatch).toHaveBeenCalledWith('background');
        expect(screen.queryByTestId('startup-splash', { includeHiddenElements: true })).toBeNull();
        expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
      } finally {
        resumeActionWatch.mockRestore();
      }
    });

    it('aligne la notification du briefing au démarrage et au retour au premier plan (#385)', async () => {
      mockedUseFonts.mockReturnValue([true, null]);
      jest.mocked(appFetch).mockClear();
      const briefingReads = () =>
        jest
          .mocked(appFetch)
          .mock.calls.filter(
            ([input]) => new URL(input as string).pathname === '/briefing/settings',
          );

      await renderRouter('./src/app');
      expect(briefingReads()).toHaveLength(1);

      await act(() => {
        for (const change of changes) change('background');
      });
      await act(() => {
        for (const change of changes) change('active');
      });
      expect(briefingReads()).toHaveLength(2);
    });

    it('aligne les notifications de la Cuisine au démarrage et au retour au premier plan (#602)', async () => {
      mockedUseFonts.mockReturnValue([true, null]);
      jest.mocked(appFetch).mockClear();
      const mealsReads = () =>
        jest
          .mocked(appFetch)
          .mock.calls.filter(([input]) => new URL(input as string).pathname === '/meals/settings');

      await renderRouter('./src/app');
      expect(mealsReads()).toHaveLength(1);

      await act(() => {
        for (const change of changes) change('background');
      });
      await act(() => {
        for (const change of changes) change('active');
      });
      expect(mealsReads()).toHaveLength(2);
    });

    it('fait partir les messages écrits hors connexion au démarrage et au retour au premier plan (#463)', async () => {
      mockedUseFonts.mockReturnValue([true, null]);
      useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
      await chatOutbox.add(CONVERSATION_ID, {
        id: 'gardé',
        text: 'Écrit sans réseau',
        afterId: null,
        at: '2026-12-25T10:00:00.000Z',
      });
      useSettingsStore.setState({ settings: undefined });
      jest.mocked(appFetch).mockClear();
      // Avant de l'envoyer, l'appli relit sa conversation : pas de doublon.
      const reads = () =>
        jest
          .mocked(appFetch)
          .mock.calls.filter(
            ([input]) =>
              new URL(input as string).pathname === `/conversations/${CONVERSATION_ID}/messages`,
          );

      await renderRouter('./src/app');
      expect(reads()).toHaveLength(1);

      await act(() => {
        for (const change of changes) change('background');
      });
      await act(() => {
        for (const change of changes) change('active');
      });
      expect(reads()).toHaveLength(2);
      useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
      await chatOutbox.remove(CONVERSATION_ID, 'gardé');
    });

    it('aligne la relève des mails importants au démarrage et au retour au premier plan (#443)', async () => {
      mockedUseFonts.mockReturnValue([true, null]);
      jest.mocked(appFetch).mockClear();
      const statusReads = () =>
        jest
          .mocked(appFetch)
          .mock.calls.filter(([input]) => new URL(input as string).pathname === '/google/status');

      await renderRouter('./src/app');
      expect(statusReads()).toHaveLength(1);

      await act(() => {
        for (const change of changes) change('background');
      });
      await act(() => {
        for (const change of changes) change('active');
      });
      expect(statusReads()).toHaveLength(2);
    });

    it('lit l’état de la voix au démarrage, sans attendre, et au retour au premier plan (#413)', async () => {
      mockedUseFonts.mockReturnValue([true, null]);
      const refresh = jest.spyOn(useVoiceStore.getState(), 'refresh');
      try {
        await renderRouter('./src/app');
        // Au démarrage (ou après un changement de serveur), la lecture ne se fie pas au cache.
        expect(refresh).toHaveBeenCalledWith({ force: true });
        refresh.mockClear();

        await act(() => {
          for (const change of changes) change('background');
        });
        await act(() => {
          for (const change of changes) change('active');
        });
        expect(refresh).toHaveBeenCalledWith();
      } finally {
        refresh.mockRestore();
      }
    });

    it('en animations réduites, l’efface sans clin d’œil, et l’appli reste utilisable', async () => {
      isReduceMotionEnabled.mockResolvedValue(true);
      mockedUseFonts.mockReturnValue([true, null]);

      await renderRouter('./src/app');

      expect(
        screen.getByTestId('startup-splash', { includeHiddenElements: true }),
      ).toBeOnTheScreen();
      // L'image fixe reste d'abord posée, puis le fondu seul l'efface.
      await act(() => {
        jest.advanceTimersByTime(300);
      });
      expect(
        screen.getByTestId('startup-splash', { includeHiddenElements: true }),
      ).toBeOnTheScreen();
      await act(() => {
        jest.advanceTimersByTime(300);
      });
      expect(screen.queryByTestId('startup-splash', { includeHiddenElements: true })).toBeNull();
      expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
    });
  });
});
