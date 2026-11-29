import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { renderRouter, screen as routerScreen, within } from 'expo-router/testing-library';
import { StyleSheet, Text, type ViewStyle } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { fetch as appFetch } from '../../src/api/fetch';
import { OfflineBanner } from '../../src/components/OfflineBanner';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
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
    it('relance /health ; s’il répond, le bandeau disparaît et la liste est relue', async () => {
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

    it('signale un code refusé comme tout autre appel : l’appli ouvre les Réglages', async () => {
      startServer(() => envelope(401, 'unauthorized', 'Code d’accès manquant ou invalide.'));
      await renderBanner();
      await goOffline();

      await fireEvent.press(retryButton());

      await waitFor(() => {
        expect(useConversationStore.getState().redirect).toEqual({ kind: 'unauthorized' });
      });
      await waitFor(() => {
        expect(retryButton()).toBeEnabled();
      });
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
});
