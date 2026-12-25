import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { renderRouter, screen as routerScreen, within } from 'expo-router/testing-library';
import { useState } from 'react';
import {
  AccessibilityInfo,
  AppState,
  type AppStateStatus,
  Pressable,
  StyleSheet,
  Text,
  type ViewStyle,
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { fetch as appFetch } from '../../src/api/fetch';
import { OfflineBanner } from '../../src/components/OfflineBanner';
import * as serverSync from '../../src/state/serverSync';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useOfflineBandStore } from '../../src/state/offlineBand';
import { useOpeningScreenStore } from '../../src/state/openingScreen';
import { CONVERSATION_ID, conversation, envelope, json, serve, type Request } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { spacing } from '../../src/theme';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);

const HEALTHY = { status: 'ok', model: 'glm-5' };
const unreachable = () => Promise.reject(new TypeError('Network request failed'));

/** A phone with a status bar: the banner takes its margin, the screens below lose it. */
const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 800 },
  insets: { top: 24, bottom: 16, left: 0, right: 0 },
};

/** Shows the top margin the screens below the banner get. */
function Screen() {
  const insets = useSafeAreaInsets();
  return <Text testID="screen">{`marge ${String(insets.top)}`}</Text>;
}

async function renderBanner(): Promise<void> {
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <OfflineBanner>
        <Screen />
      </OfflineBanner>
    </SafeAreaProvider>,
  );
}

async function goOffline(): Promise<void> {
  await act(() => {
    useConversationStore.getState().reportFailure({ kind: 'offline' }, null);
  });
}

async function goOnline(): Promise<void> {
  await act(() => {
    useConversationStore.getState().reportSuccess();
  });
}

const ANNOUNCEMENT = 'Murphy fait dodo : impossible de joindre le serveur.';

/**
 * « Réessayer » on screen; a longer name for screen readers, since the screen below may have its
 * own « Réessayer » (a conversation that did not load).
 */
const RETRY_NAME = 'Réessayer de joindre le serveur';

function retryButton() {
  return screen.getByRole('button', { name: RETRY_NAME });
}

/**
 * The server, behind the fake `fetch`: `health` answers `/health`; the list holds one
 * conversation.
 */
function startServer(health: (request: Request) => Response | Promise<Response>): Request[] {
  return serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.path === '/health') return health(request);
    if (request.method === 'GET' && request.path === '/conversations')
      return json({ conversations: [conversation(CONVERSATION_ID)] });
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
}

function paths(requests: Request[]): string[] {
  return requests.map((request) => request.path);
}

beforeEach(() => {
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
  useConversationStore.setState({ connectivity: 'online', redirect: null, conversations: [] });
  useOpeningScreenStore.setState({ inView: false });
  useOfflineBandStore.setState({ screens: 0 });
});

describe('bandeau « Murphy fait dodo »', () => {
  it('ne s’affiche pas tant que le serveur répond', async () => {
    await renderBanner();

    expect(screen.queryByText('Murphy fait dodo')).toBeNull();
    expect(screen.getByTestId('screen')).toHaveTextContent('marge 24');
  });

  it('s’affiche dès qu’un appel ne joint pas le serveur, annoncé aux lecteurs d’écran', async () => {
    await renderBanner();

    await goOffline();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Murphy fait dodo', { exact: false });
    expect(alert).toHaveTextContent('Impossible de joindre le serveur.', { exact: false });
    expect(alert).toHaveProp('accessibilityLiveRegion', 'polite');
    // The mascot sleeps, and is not announced a second time: the text already says it.
    expect(screen.getByTestId('murphy-dodo', { includeHiddenElements: true })).toHaveProp(
      'accessible',
      false,
    );
    expect(screen.queryByRole('image')).toBeNull();
    expect(retryButton()).toBeEnabled();
    expect(retryButton()).toHaveTextContent('Réessayer');
  });

  it('est annoncé une fois à chaque passage hors ligne, iOS compris', async () => {
    // Already a mock under jest-expo: it keeps the calls of the tests before.
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    await renderBanner();
    expect(announce).not.toHaveBeenCalled();

    startServer(unreachable);
    await goOffline();
    await goOffline();
    // A check that fails redraws the banner: nothing new to announce.
    await fireEvent.press(retryButton());
    await waitFor(() => {
      expect(retryButton()).toBeEnabled();
    });
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenLastCalledWith(ANNOUNCEMENT);

    await goOnline();
    expect(announce).toHaveBeenCalledTimes(1);
    await goOffline();
    expect(announce).toHaveBeenCalledTimes(2);
    announce.mockRestore();
  });

  it('ne remonte pas les écrans : ils gardent leur état quand le bandeau va et vient', async () => {
    function Counter() {
      const [count, setCount] = useState(0);
      return (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setCount(count + 1);
          }}
        >
          <Text>{`compteur ${String(count)}`}</Text>
        </Pressable>
      );
    }
    await render(
      <SafeAreaProvider initialMetrics={METRICS}>
        <OfflineBanner>
          <Counter />
        </OfflineBanner>
      </SafeAreaProvider>,
    );
    await fireEvent.press(screen.getByText('compteur 0'));

    await goOffline();
    await goOnline();

    expect(screen.getByText('compteur 1')).toBeOnTheScreen();
  });

  it('prend la marge du haut de l’écran : les écrans en dessous ne la gardent pas', async () => {
    await renderBanner();

    await goOffline();

    expect(
      StyleSheet.flatten(screen.getByTestId('offline-banner').props['style'] as ViewStyle),
    ).toMatchObject({
      paddingTop: METRICS.insets.top + spacing[2],
    });
    expect(screen.getByTestId('screen')).toHaveTextContent('marge 0');
  });

  it('s’efface quand l’accueil est en vue : c’est lui qui montre « Murphy fait dodo » (#298)', async () => {
    await renderBanner();
    await goOffline();
    expect(screen.getByTestId('offline-banner')).toBeOnTheScreen();

    await act(() => {
      useOpeningScreenStore.getState().setInView(true);
    });

    expect(screen.queryByTestId('offline-banner')).toBeNull();
    // Les écrans récupèrent leur marge du haut : le bandeau ne la prend plus.
    expect(screen.getByTestId('screen')).toHaveTextContent('marge 24');

    await act(() => {
      useOpeningScreenStore.getState().setInView(false);
    });
    expect(screen.getByTestId('offline-banner')).toBeOnTheScreen();
    expect(screen.getByTestId('screen')).toHaveTextContent('marge 0');
  });

  it('s’efface tant qu’un écran montre son propre bandeau « Hors connexion » (#463)', async () => {
    await renderBanner();
    await goOffline();

    // Deux écrans de la pile le déclarent (la séance, au-dessus de la page Entraînement).
    await act(() => {
      useOfflineBandStore.getState().enter();
      useOfflineBandStore.getState().enter();
    });
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    expect(screen.getByTestId('screen')).toHaveTextContent('marge 24');

    await act(() => {
      useOfflineBandStore.getState().leave();
    });
    expect(screen.queryByTestId('offline-banner')).toBeNull();

    await act(() => {
      useOfflineBandStore.getState().leave();
    });
    expect(screen.getByTestId('offline-banner')).toBeOnTheScreen();
  });

  it('a un bouton « Réessayer » d’au moins 44 px', async () => {
    await renderBanner();
    await goOffline();

    const style = StyleSheet.flatten(retryButton().props['style'] as ViewStyle);
    expect(style?.minHeight).toBeGreaterThanOrEqual(44);
    expect(style?.minWidth).toBeGreaterThanOrEqual(44);
  });

  it('disparaît dès qu’un appel réussit, quel qu’il soit', async () => {
    startServer(() => json(HEALTHY));
    await renderBanner();
    await goOffline();

    await act(async () => {
      await useConversationStore.getState().refreshList();
    });

    expect(screen.queryByText('Murphy fait dodo')).toBeNull();
    expect(screen.getByTestId('screen')).toHaveTextContent('marge 24');
  });

  describe('« Réessayer »', () => {
    it('relance /health ; s’il répond, le bandeau disparaît, la liste est relue et les files repartent', async () => {
      const sync = jest.spyOn(serverSync, 'syncWithServer').mockImplementation(() => undefined);
      const requests = startServer(() => json(HEALTHY));
      await renderBanner();
      await goOffline();

      await fireEvent.press(retryButton());

      await waitFor(() => {
        expect(paths(requests)).toEqual(['/health', '/conversations']);
      });
      expect(screen.queryByText('Murphy fait dodo')).toBeNull();
      expect(useConversationStore.getState().connectivity).toBe('online');
      expect(useConversationStore.getState().conversations).toHaveLength(1);
      expect(sync).toHaveBeenCalledTimes(1);
      sync.mockRestore();
    });

    it('fait disparaître le bandeau dès la réponse de /health, même si la liste est refusée', async () => {
      serve(fetchMock, TEST_SETTINGS.serverUrl, (request) =>
        request.path === '/health'
          ? json(HEALTHY)
          : envelope(500, 'internal', 'Erreur interne du serveur.'),
      );
      await renderBanner();
      await goOffline();

      await fireEvent.press(retryButton());

      await waitFor(() => {
        expect(screen.queryByText('Murphy fait dodo')).toBeNull();
      });
      expect(useConversationStore.getState().connectivity).toBe('online');
    });

    it('montre que la vérification est en cours, et ne la relance pas avant sa réponse', async () => {
      let answer!: (response: Response) => void;
      const requests = startServer(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      );
      await renderBanner();
      await goOffline();

      await fireEvent.press(retryButton());
      await fireEvent.press(retryButton());

      expect(retryButton()).toBeDisabled();
      expect(retryButton()).toBeBusy();
      expect(paths(requests)).toEqual(['/health']);

      await act(async () => {
        answer(json(HEALTHY));
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(screen.queryByText('Murphy fait dodo')).toBeNull();
      });
    });

    it('abandonne la vérification au bout de 3 s, comme la lecture des phrases (#298)', async () => {
      jest.useFakeTimers();
      try {
        // Un serveur qui ne répond jamais : la vérification attend son abandon, pas la réponse.
        fetchMock.mockImplementation(
          (_input: Parameters<typeof appFetch>[0], init: RequestInit = {}) =>
            new Promise<Response>((_resolve, reject) => {
              init.signal?.addEventListener('abort', () => {
                reject(init.signal?.reason as Error);
              });
            }),
        );
        await renderBanner();
        await goOffline();

        await fireEvent.press(retryButton());

        await jest.advanceTimersByTimeAsync(2_999);
        expect(retryButton()).toBeDisabled();

        await jest.advanceTimersByTimeAsync(1);
        await waitFor(() => {
          expect(retryButton()).toBeEnabled();
        });
        // Le serveur n'a pas répondu : le bandeau reste, et une nouvelle vérification est possible.
        expect(screen.getByText('Murphy fait dodo')).toBeOnTheScreen();
        expect(useConversationStore.getState().connectivity).toBe('offline');
      } finally {
        jest.useRealTimers();
      }
    });

    it('laisse le bandeau si le serveur reste injoignable, et permet de réessayer', async () => {
      const requests = startServer(unreachable);
      await renderBanner();
      await goOffline();

      await fireEvent.press(retryButton());

      await waitFor(() => {
        expect(retryButton()).toBeEnabled();
      });
      expect(retryButton()).not.toBeBusy();
      expect(screen.getByText('Murphy fait dodo')).toBeOnTheScreen();
      expect(useConversationStore.getState().connectivity).toBe('offline');
      expect(paths(requests)).toEqual(['/health']);
    });

    it('sur un code refusé, le serveur a répondu : le bandeau disparaît et l’appli ouvre les Réglages', async () => {
      startServer(() => envelope(401, 'unauthorized', 'Code d’accès manquant ou invalide.'));
      await renderBanner();
      await goOffline();

      await fireEvent.press(retryButton());

      await waitFor(() => {
        expect(useConversationStore.getState().redirect).toEqual({ kind: 'unauthorized' });
      });
      expect(screen.queryByText('Murphy fait dodo')).toBeNull();
      expect(useConversationStore.getState().connectivity).toBe('online');
    });

    it('ne remet pas le bandeau si un autre appel a réussi pendant une vérification lente', async () => {
      let fail!: (error: Error) => void;
      startServer(
        () =>
          new Promise<Response>((_resolve, reject) => {
            fail = reject;
          }),
      );
      await renderBanner();
      await goOffline();
      await fireEvent.press(retryButton());

      await goOnline();
      await act(async () => {
        fail(new TypeError('Network request failed'));
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(useConversationStore.getState().connectivity).toBe('online');
      });
      expect(screen.queryByText('Murphy fait dodo')).toBeNull();
    });
  });
});

describe('bandeau dans l’appli', () => {
  beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

  beforeEach(() => {
    resetSecureStore();
    seedSettings();
    useSettingsStore.setState({ settings: undefined });
  });

  it.each([
    ['des Réglages', '/settings'],
    ['d’une discussion', `/c/${CONVERSATION_ID}`],
  ])('s’affiche au-dessus %s quand le serveur est injoignable', async (_screen, initialUrl) => {
    fetchMock.mockImplementation(unreachable);

    await renderRouter('./src/app', { initialUrl });

    const banner = await routerScreen.findByTestId('offline-banner');
    expect(within(banner).getByText('Murphy fait dodo')).toBeOnTheScreen();
    expect(within(banner).getByRole('button', { name: RETRY_NAME })).toBeOnTheScreen();
  });

  it('demande à l’en-tête natif des Réglages de laisser la marge du haut au bandeau', async () => {
    fetchMock.mockImplementation(unreachable);
    await renderRouter('./src/app', { initialUrl: '/settings' });
    await routerScreen.findByTestId('offline-banner');

    expect(nativeHeaderProps()['consumeTopInset']).toBe(false);

    await goOnline();
    expect(nativeHeaderProps()['consumeTopInset']).toBe(true);
  });
});

describe('reconnexion automatique (#520)', () => {
  let appStateHandlers: ((state: AppStateStatus) => void)[] = [];

  /** The app goes to this state: each listener learns it, as on the phone. */
  async function appStateBecomes(state: AppStateStatus): Promise<void> {
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: state });
    await act(() => {
      for (const handler of appStateHandlers) handler(state);
    });
  }

  async function wait(ms: number): Promise<void> {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(serverSync, 'syncWithServer').mockImplementation(() => undefined);
    appStateHandlers = [];
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
      appStateHandlers.push(handler);
      return {
        remove: () => {
          appStateHandlers = appStateHandlers.filter((one) => one !== handler);
        },
      };
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('hors ligne, redemande /health toutes les 15 s ; à la réponse, le bandeau part et la liste est relue', async () => {
    let reachable = false;
    const requests = startServer(() => (reachable ? json(HEALTHY) : unreachable()));
    await renderBanner();
    await goOffline();

    await wait(14_999);
    expect(paths(requests)).toEqual([]);
    await wait(1);
    expect(paths(requests)).toEqual(['/health']);
    expect(screen.getByText('Murphy fait dodo')).toBeOnTheScreen();

    reachable = true;
    await wait(15_000);
    const healthChecks = () => paths(requests).filter((path) => path === '/health');
    expect(healthChecks()).toHaveLength(2);
    expect(paths(requests)).toContain('/conversations');
    expect(screen.queryByText('Murphy fait dodo')).toBeNull();
    expect(useConversationStore.getState().connectivity).toBe('online');

    // De nouveau joignable : plus de vérification.
    await wait(60_000);
    expect(healthChecks()).toHaveLength(2);
  });

  it('à la reconnexion, relance une fois les synchronisations du retour au premier plan : les files hors ligne partent', async () => {
    const sync = jest.spyOn(serverSync, 'syncWithServer').mockImplementation(() => undefined);
    startServer(() => json(HEALTHY));
    await renderBanner();
    await goOffline();

    await wait(15_000);
    expect(sync).toHaveBeenCalledTimes(1);

    await wait(60_000);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('ne vérifie rien tant que le serveur répond', async () => {
    const requests = startServer(() => json(HEALTHY));
    await renderBanner();

    await wait(60_000);

    expect(paths(requests)).toEqual([]);
  });

  it('s’arrête en arrière-plan, et reprend au retour au premier plan', async () => {
    const requests = startServer(unreachable);
    await renderBanner();
    await goOffline();

    await appStateBecomes('background');
    await wait(60_000);
    expect(paths(requests)).toEqual([]);

    await appStateBecomes('active');
    await wait(15_000);
    expect(paths(requests)).toEqual(['/health']);
  });
});

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
}

/** The props of the native header (react-native-screens) of the screen on top. */
function nativeHeaderProps(): Record<string, unknown> {
  const pending: unknown[] = [routerScreen.toJSON()];
  let found: HostNode | null = null;
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) pending.push(...(node as unknown[]));
    else if (node !== null && typeof node === 'object') {
      const host = node as HostNode;
      if (host.type === 'RNSScreenStackHeaderConfig') found = host;
      pending.push(...(host.children ?? []));
    }
  }
  if (found === null) throw new Error('Aucun en-tête natif dans l’arbre rendu');
  return found.props;
}
