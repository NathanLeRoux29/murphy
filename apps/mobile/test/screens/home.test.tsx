import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import {
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  conversation,
  envelope,
  json,
  serve,
  type Request,
} from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
const NEW_ID = 'a1b2c3d4-e5f6-4789-8abc-def012345678';

/** The server; `list` answers `GET /conversations`. Messages are always empty. */
function server(list: (request: Request) => Response | Promise<Response>): Request[] {
  return serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    if (request.method === 'GET' && request.path === '/conversations') return list(request);
    if (request.method === 'POST' && request.path === '/conversations')
      return json(conversation(NEW_ID, null), 201);
    if (request.method === 'GET' && request.path.endsWith('/messages'))
      return json({ messages: [] });
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({ settings: undefined });
  fetchMock.mockReset();
  // Comme au lancement de l'appli : aucune conversation ouverte (le store survit aux tests).
  useMessageStore.setState({ conversationId: null, loaded: false });
  useConversationStore.setState({ conversations: [], loaded: false, error: null, redirect: null });
});

describe('ouverture de l’appli', () => {
  it('ouvre la conversation la plus récente', async () => {
    const older = { ...conversation(OTHER_CONVERSATION_ID), updatedAt: '2026-11-29T09:00:00.000Z' };
    const requests = server(() => json({ conversations: [conversation(CONVERSATION_ID), older] }));

    await renderRouter('./src/app');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it('ne lit la liste qu’une fois au lancement : l’accueil et le layout partagent la lecture', async () => {
    const requests = server(() => json({ conversations: [conversation(CONVERSATION_ID)] }));

    await renderRouter('./src/app');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(requests.filter((r) => r.method === 'GET' && r.path === '/conversations')).toHaveLength(
      1,
    );
  });

  it('crée une conversation quand il n’y en a aucune, puis l’ouvre', async () => {
    const requests = server(() => json({ conversations: [] }));

    await renderRouter('./src/app');

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${NEW_ID}`);
    });
    expect(requests.filter((r) => r.method === 'POST' && r.path === '/conversations')).toHaveLength(
      1,
    );
  });

  it('affiche « Murphy » pendant l’ouverture', async () => {
    let answer: (response: Response) => void = () => undefined;
    server(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );

    await renderRouter('./src/app');

    expect(screen.getByText('Murphy')).toBeOnTheScreen();
    expect(screen).toHavePathname('/');
    // La lecture en cours serait partagée par celles des tests suivants : elle se termine ici.
    await act(async () => {
      answer(json({ conversations: [conversation(CONVERSATION_ID)] }));
      await Promise.resolve();
    });
  });

  it('dit que le serveur est injoignable et propose de réessayer', async () => {
    let offline = true;
    server(() =>
      offline
        ? Promise.reject(new TypeError('Network request failed'))
        : json({ conversations: [conversation(CONVERSATION_ID)] }),
    );
    await renderRouter('./src/app');
    expect(
      await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    offline = false;

    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
  });

  it('ouvre les Réglages avec « Code d’accès incorrect. » quand le code est refusé', async () => {
    server(() => envelope(401, 'unauthorized', "Code d'accès incorrect."));

    await renderRouter('./src/app');

    await waitFor(() => {
      expect(screen).toHavePathname('/settings');
    });
    expect(screen.getByText("Code d'accès incorrect.")).toBeOnTheScreen();
  });

  it('ne quitte pas l’écran ouvert entre-temps quand la liste arrive', async () => {
    let answer: (response: Response) => void = () => undefined;
    server(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    await renderRouter('./src/app');
    await act(() => {
      router.push('/settings');
    });

    await act(async () => {
      answer(json({ conversations: [conversation(CONVERSATION_ID)] }));
      await Promise.resolve();
    });

    expect(screen).toHavePathname('/settings');
  });

  it('ne rouvre pas les Réglages pour un refus arrivé après avoir quitté l’écran', async () => {
    let answer: (response: Response) => void = () => undefined;
    server(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    await renderRouter('./src/app');
    await act(() => {
      router.push('/settings');
    });

    await act(async () => {
      answer(envelope(401, 'unauthorized', "Code d'accès incorrect."));
      await Promise.resolve();
    });

    expect(screen).toHavePathname('/settings');
    expect(screen.queryByText("Code d'accès incorrect.")).toBeNull();
  });

  it('dit pourquoi la création a échoué', async () => {
    serve(fetchMock, TEST_SETTINGS.serverUrl, (request) =>
      request.method === 'GET'
        ? json({ conversations: [] })
        : envelope(429, 'rate_limited', 'Trop de requêtes. Réessaie dans un instant.'),
    );

    await renderRouter('./src/app');

    expect(
      await screen.findByText('Trop de requêtes. Réessaie dans un instant.'),
    ).toBeOnTheScreen();
    expect(screen).toHavePathname('/');
  });
});
