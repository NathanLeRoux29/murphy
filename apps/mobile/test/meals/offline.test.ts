import { fetch as appFetch } from '../../src/api/fetch';
import { failureOf } from '../../src/api/errors';
import { readMeals } from '../../src/meals/offline';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { isOffline } from '../../src/training/offline';
import { envelope, json, serve } from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);

const WEEK = { start: '2026-12-28', slots: [] };

function connectivity(): string {
  return useConversationStore.getState().connectivity;
}

async function failureOfRead(): Promise<unknown> {
  try {
    await readMeals((api) => api.getWeek());
  } catch (error) {
    return error;
  }
  throw new Error('la lecture a réussi');
}

beforeEach(() => {
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
  useConversationStore.setState({ connectivity: 'online' });
});

describe('lecture de la semaine des repas et état hors connexion (#600)', () => {
  it('passe hors connexion quand le serveur ne répond pas', async () => {
    serve(fetchMock, TEST_SETTINGS.serverUrl, () => {
      throw new TypeError('Network request failed');
    });

    const error = await failureOfRead();

    expect(failureOf(error)).toEqual({ kind: 'offline' });
    expect(isOffline(error)).toBe(true);
    expect(connectivity()).toBe('offline');
  });

  it('redevient en ligne à la première réponse, même d’erreur', async () => {
    useConversationStore.setState({ connectivity: 'offline' });
    serve(fetchMock, TEST_SETTINGS.serverUrl, () => json(WEEK));

    await expect(readMeals((api) => api.getWeek())).resolves.toEqual(WEEK);
    expect(connectivity()).toBe('online');

    useConversationStore.setState({ connectivity: 'offline' });
    serve(fetchMock, TEST_SETTINGS.serverUrl, () =>
      envelope(400, 'invalid_request', 'Le jour doit être une date AAAA-MM-JJ.'),
    );

    expect(isOffline(await failureOfRead())).toBe(false);
    expect(connectivity()).toBe('online');
  });

  it('une page d’erreur d’un relais n’est pas « hors connexion » pour la semaine', async () => {
    serve(
      fetchMock,
      TEST_SETTINGS.serverUrl,
      () => new Response('<html>502</html>', { status: 502 }),
    );

    expect(isOffline(await failureOfRead())).toBe(false);
    expect(connectivity()).toBe('online');
  });
});
