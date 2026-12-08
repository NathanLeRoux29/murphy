import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { GREETINGS_CACHE_KEY, loadCachedGreetings } from '../../src/greetings/cache';
import { localDateOf } from '../../src/format/greetings';
import { refreshGreetings } from '../../src/greetings/refresh';
import { secureStoreData, resetSecureStore, seedSettings } from '../secureStore';

jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

const fetchMock = jest.mocked(appFetch);

/** One greeting of a period, as the server sends it. */
function greeting(period: string, title: string) {
  return { period, title, subtitle: 'De quoi veux-tu parler ?' };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({
    settings: {
      serverUrl: 'http://192.168.1.10:3000',
      accessToken: 'code-de-test-factice-0123456789',
    },
  });
  fetchMock.mockReset();
});

describe('mise à jour des phrases en tâche de fond', () => {
  it('lit GET /greetings à la date du jour et met le cache pour la prochaine ouverture', async () => {
    fetchMock.mockResolvedValue(
      json({ greetings: [greeting('morning', 'Salut Sam ! Prêt pour la muscu ?')] }),
    );

    await expect(refreshGreetings()).resolves.toBeUndefined();

    const date = localDateOf(new Date());
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://192.168.1.10:3000/greetings?date=${date}`);
    expect(loadCachedGreetings()).toEqual({
      date,
      greetings: [greeting('morning', 'Salut Sam ! Prêt pour la muscu ?')],
    });
  });

  it('remplace le cache d’un jour précédent', async () => {
    secureStoreData.set(
      GREETINGS_CACHE_KEY,
      JSON.stringify({ date: '2026-12-07', greetings: [greeting('morning', 'Hier.')] }),
    );
    fetchMock.mockResolvedValue(json({ greetings: [greeting('morning', "Aujourd'hui.")] }));

    await refreshGreetings();

    expect(loadCachedGreetings()?.date).toBe(localDateOf(new Date()));
    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', "Aujourd'hui.")]);
  });

  it('hors ligne, ne change rien et ne plante pas', async () => {
    secureStoreData.set(
      GREETINGS_CACHE_KEY,
      JSON.stringify({ date: '2026-12-07', greetings: [greeting('morning', 'Hier.')] }),
    );
    fetchMock.mockRejectedValue(new Error('réseau coupé'));

    await expect(refreshGreetings()).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(loadCachedGreetings()?.date).toBe('2026-12-07');
  });

  it('sans réglages enregistrés, rien n’est envoyé et le cache reste', async () => {
    useSettingsStore.setState({ settings: null });

    await expect(refreshGreetings()).resolves.toBeUndefined();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(loadCachedGreetings()).toBeNull();
  });

  it('réponse illisible, rien n’est mis en cache et rien ne plante', async () => {
    fetchMock.mockResolvedValue(json({ greetings: 'beaucoup' }));

    await expect(refreshGreetings()).resolves.toBeUndefined();

    expect(loadCachedGreetings()).toBeNull();
  });

  it('le serveur refuse la date, rien n’est mis en cache', async () => {
    fetchMock.mockResolvedValue(
      json(
        {
          error: {
            code: 'invalid_request',
            message: 'La date doit être un jour au format AAAA-MM-JJ.',
          },
        },
        400,
      ),
    );

    await expect(refreshGreetings()).resolves.toBeUndefined();

    expect(loadCachedGreetings()).toBeNull();
  });
});
