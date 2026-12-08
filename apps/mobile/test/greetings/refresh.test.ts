import type { Greeting } from '@murphy/shared';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import {
  loadCachedGreetings,
  saveCachedGreetings,
  type CachedGreetings,
} from '../../src/greetings/cache';
import { localDateOf } from '../../src/format/greetings';
import { refreshGreetings } from '../../src/greetings/refresh';
import { useConversationStore } from '../../src/state/conversations';
import { nativeSecureStoreMock, resetSecureStore, seedSettings } from '../secureStore';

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
  useConversationStore.setState({ connectivity: 'online', redirect: null });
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
    await saveCachedGreetings({
      date: '2026-12-07',
      greetings: [greeting('morning', 'Hier.') as Greeting],
    });
    fetchMock.mockResolvedValue(json({ greetings: [greeting('morning', "Aujourd'hui.")] }));

    await refreshGreetings();

    expect(loadCachedGreetings()?.date).toBe(localDateOf(new Date()));
    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', "Aujourd'hui.")]);
  });

  it('hors ligne, ne change rien et ne plante pas', async () => {
    await saveCachedGreetings({
      date: '2026-12-07',
      greetings: [greeting('morning', 'Hier.') as Greeting],
    });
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

  it('réponse illisible, le cache du jour reste en place et rien ne plante', async () => {
    const kept: CachedGreetings = {
      date: localDateOf(new Date()),
      greetings: [greeting('morning', 'Salut Sam !') as Greeting],
    };
    await saveCachedGreetings(kept);
    fetchMock.mockResolvedValue(json({ greetings: 'beaucoup' }));

    await expect(refreshGreetings()).resolves.toBeUndefined();

    expect(loadCachedGreetings()).toEqual(kept);
  });

  it('le serveur refuse la date, le cache du jour reste en place', async () => {
    const kept: CachedGreetings = {
      date: localDateOf(new Date()),
      greetings: [greeting('morning', 'Salut Sam !') as Greeting],
    };
    await saveCachedGreetings(kept);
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

    expect(loadCachedGreetings()).toEqual(kept);
  });

  it('deux lectures qui se chevauchent : la réponse de la plus récente gagne', async () => {
    let answerFirst: (() => void) | undefined;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            // La première lecture attend : la plus récente répond avant elle.
            answerFirst = () => {
              resolve(json({ greetings: [greeting('morning', 'Lente.')] }));
            };
          }),
      )
      .mockResolvedValueOnce(json({ greetings: [greeting('morning', 'Rapide.')] }));

    const slow = refreshGreetings();
    const fast = refreshGreetings();
    await fast;
    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', 'Rapide.')]);

    answerFirst?.();
    await slow;
    // La réponse plus ancienne n'a pas repris la main sur le cache.
    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', 'Rapide.')]);
  });

  it('deux lectures qui se chevauchent dans l’autre sens : la dernière finie garde le cache', async () => {
    let answerSecond: (() => void) | undefined;
    fetchMock
      .mockResolvedValueOnce(json({ greetings: [greeting('morning', 'Rapide.')] }))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            answerSecond = () => {
              resolve(json({ greetings: [greeting('morning', 'Lente.')] }));
            };
          }),
      );

    const fast = refreshGreetings();
    const slow = refreshGreetings();
    await fast;
    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', 'Rapide.')]);

    answerSecond?.();
    await slow;
    // La plus récente des deux lectures est celle qui finit : elle gagne.
    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', 'Lente.')]);
  });

  it('la récente répond, puis l’ancienne pendant son écriture : la récente reste', async () => {
    let answerSlow: (() => void) | undefined;
    let answerFast: (() => void) | undefined;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            answerSlow = () => {
              resolve(json({ greetings: [greeting('morning', 'Ancienne.')] }));
            };
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            answerFast = () => {
              resolve(json({ greetings: [greeting('morning', 'Récente.')] }));
            };
          }),
      );

    const slow = refreshGreetings();
    const fast = refreshGreetings();
    // La récente répond, puis l'ancienne tout de suite après : aucune des deux écritures n'a
    // encore eu le temps de finir, la décision doit se prendre dans la file, à l'heure de l'écriture.
    answerFast?.();
    answerSlow?.();
    await Promise.all([slow, fast]);

    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', 'Récente.')]);
  });
});

describe('la vérification du serveur de l’accueil (#298)', () => {
  /** A fetch that answers nothing until the request is aborted, as a server that hangs. */
  function hangingFetch(_input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(init.signal?.reason as Error);
      });
    });
  }

  it('abandonne la lecture au bout de 3 s, puis déclare le serveur injoignable', async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementation(hangingFetch);
      const done = refreshGreetings();

      await jest.advanceTimersByTimeAsync(2_999);
      // La phrase normale reste affichée tant que rien n'a tranché.
      expect(useConversationStore.getState().connectivity).toBe('online');

      await jest.advanceTimersByTimeAsync(1);
      await expect(done).resolves.toBeUndefined();
      expect(useConversationStore.getState().connectivity).toBe('offline');
    } finally {
      jest.useRealTimers();
    }
  });

  it('une lecture qui réussit déclare le serveur joignable : l’accueil peut reprendre', async () => {
    useConversationStore.setState({ connectivity: 'offline' });
    fetchMock.mockResolvedValue(json({ greetings: [greeting('morning', 'Salut Sam !')] }));

    await expect(refreshGreetings()).resolves.toBeUndefined();

    expect(useConversationStore.getState().connectivity).toBe('online');
    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', 'Salut Sam !')]);
  });

  it('une lecture dépassée qui échoue après une réussite plus récente ne dit pas le serveur injoignable', async () => {
    // La première lecture traîne (le réseau de la visite 1) ; le propriétaire repart et revient,
    // la seconde réussit vite, puis la première échoue à son tour.
    let failFirst!: (error: Error) => void;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise<Response>((_resolve, reject) => {
            failFirst = reject;
          }),
      )
      .mockResolvedValueOnce(json({ greetings: [greeting('morning', 'Rapide.')] }));
    const slow = refreshGreetings();
    await expect(refreshGreetings()).resolves.toBeUndefined();
    expect(useConversationStore.getState().connectivity).toBe('online');

    failFirst(new TypeError('Network request failed'));
    await expect(slow).resolves.toBeUndefined();

    // La lecture dépassée est plus ancienne que la dernière tranchée : elle ne rapporte rien.
    expect(useConversationStore.getState().connectivity).toBe('online');
  });

  it('une réussite ancienne qui arrive après un échec plus récent ne fait pas revenir la phrase', async () => {
    // La seconde lecture échoue hors ligne ; la première, plus ancienne, répond ensuite.
    let answerFirst!: (response: Response) => void;
    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            answerFirst = resolve;
          }),
      )
      .mockRejectedValueOnce(new TypeError('Network request failed'));
    const slow = refreshGreetings();
    await expect(refreshGreetings()).resolves.toBeUndefined();
    expect(useConversationStore.getState().connectivity).toBe('offline');

    answerFirst(json({ greetings: [greeting('morning', 'Lente.')] }));
    await expect(slow).resolves.toBeUndefined();

    // La lecture ancienne ne tranche plus : le verdict le plus récent reste.
    expect(useConversationStore.getState().connectivity).toBe('offline');
    expect(loadCachedGreetings()?.greetings).toEqual([greeting('morning', 'Lente.')]);
  });

  it.each([
    ['un code refusé', json({ error: { code: 'unauthorized', message: 'Non.' } }, 401)],
    ['une date refusée', json({ error: { code: 'invalid_request', message: 'Non.' } }, 400)],
    ['une réponse illisible', json({ greetings: 'beaucoup' })],
  ])('%s ne déclare ni injoignable ni joignable : la lecture reste une tâche de fond', async () => {
    useConversationStore.setState({ connectivity: 'offline' });

    await expect(refreshGreetings()).resolves.toBeUndefined();

    expect(useConversationStore.getState().connectivity).toBe('offline');
  });

  it('une écriture du cache qui échoue ne déclare pas le serveur injoignable : il a répondu', async () => {
    fetchMock.mockResolvedValue(json({ greetings: [greeting('morning', 'Salut Sam !')] }));
    const before = JSON.stringify(loadCachedGreetings());
    const failingWrite = jest
      .spyOn(nativeSecureStoreMock.default, 'setValueWithKeyAsync')
      .mockRejectedValueOnce(new Error('stockage indisponible'));
    try {
      await expect(refreshGreetings()).resolves.toBeUndefined();
    } finally {
      failingWrite.mockRestore();
    }

    // Le serveur a répondu : l'accueil reste à une phrase normale.
    expect(useConversationStore.getState().connectivity).toBe('online');
    // Le cache, lui, n'a pas changé ; la prochaine lecture réécrira.
    expect(JSON.stringify(loadCachedGreetings())).toBe(before);
  });

  it('sans réglages enregistrés, ni appel ni déclaration : le serveur est inconnu, pas injoignable', async () => {
    useSettingsStore.setState({ settings: null });
    useConversationStore.setState({ connectivity: 'offline' });

    await expect(refreshGreetings()).resolves.toBeUndefined();

    expect(fetchMock).not.toHaveBeenCalled();
    // Un serveur inconnu ne dit ni « dodo » ni « en ligne » : l'état reste ce qu'il était.
    expect(useConversationStore.getState().connectivity).toBe('offline');
  });
});
