import { greetingSchema } from '@murphy/shared';

import {
  GREETINGS_CACHE_KEY,
  loadCachedGreetings,
  saveCachedGreetings,
  type CachedGreetings,
} from '../../src/greetings/cache';
import { secureStoreData, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);

/** The greetings of a day, as the server sent them. */
const CACHED: CachedGreetings = {
  date: '2026-12-08',
  greetings: [
    {
      period: 'morning',
      title: 'Salut Sam ! Prêt pour la muscu de ce soir ?',
      subtitle: 'On y va ?',
    },
    { period: 'night', title: 'Encore une chose avant de dormir ?', subtitle: 'On regarde ça ?' },
  ],
};

beforeEach(() => {
  resetSecureStore();
  seedSettings();
});

describe('cache local des phrases personnalisées', () => {
  it('lit ce que `saveCachedGreetings` a écrit, sous une clé dédiée', async () => {
    await saveCachedGreetings(CACHED);

    expect(secureStoreData.has(GREETINGS_CACHE_KEY)).toBe(true);
    expect(loadCachedGreetings()).toEqual(CACHED);
  });

  it('ne rend rien quand le cache est vide', () => {
    expect(loadCachedGreetings()).toBeNull();
  });

  it('ne rend rien quand ce qui est stocké est illisible', async () => {
    await saveCachedGreetings(CACHED);
    secureStoreData.set(GREETINGS_CACHE_KEY, '{pas du json');

    expect(loadCachedGreetings()).toBeNull();
  });

  it.each([
    ['pas un objet', '"texte seul"'],
    ['date absente', '{"greetings":[]}'],
    ['phrases absentes', '{"date":"2026-12-08"}'],
    ['phrase illisible', '{"date":"2026-12-08","greetings":[{"period":"midi","title":42}]}'],
    [
      'période inconnue',
      '{"date":"2026-12-08","greetings":[{"period":"soir","title":"a","subtitle":"b"}]}',
    ],
  ])('ne rend rien quand le stockage contient %s', (content) => {
    secureStoreData.set(GREETINGS_CACHE_KEY, content);

    expect(loadCachedGreetings()).toBeNull();
  });

  it('n’efface pas ce que les réglages ont stocké', async () => {
    await saveCachedGreetings(CACHED);

    expect(secureStoreData.get('murphy.serverUrl')).toBeDefined();
    expect(secureStoreData.get('murphy.accessToken')).toBeDefined();
  });

  it('les phrases stockées restent celles du schéma partagé', () => {
    for (const greeting of CACHED.greetings) {
      expect(greetingSchema.safeParse(greeting).success).toBe(true);
    }
  });

  describe('taille du cache', () => {
    /** A cache that cannot fit as is: a hundred valid phrases, at the shared schema's limits. */
    function hugeCache(): CachedGreetings {
      return {
        date: '2026-12-08',
        greetings: Array.from({ length: 100 }, (_, index) => ({
          period: 'morning' as const,
          title: `Phrase ${String(index)} ${'éàîç'.repeat(8)}`, // 42 caractères, dont des accents
          subtitle: '… et une sous-question, avec des accents et une fin suspensive…',
        })),
      };
    }

    it('garde moins de phrases plutôt que rien au-delà de 2048 octets', async () => {
      const huge = hugeCache();

      await saveCachedGreetings(huge);

      const stored = secureStoreData.get(GREETINGS_CACHE_KEY);
      expect(stored).toBeDefined();
      expect(new TextEncoder().encode(stored ?? '').length).toBeLessThanOrEqual(2048);
      const loaded = loadCachedGreetings();
      expect(loaded?.date).toBe(huge.date);
      expect(loaded?.greetings.length).toBeGreaterThanOrEqual(1);
      expect(loaded?.greetings.length).toBeLessThan(huge.greetings.length);
      // Les premières phrases restent, les dernières cèdent la place.
      expect(loaded?.greetings[0]).toEqual(huge.greetings[0]);
    });

    it('garde toutes les phrases quand elles tiennent sous la limite', async () => {
      await saveCachedGreetings(CACHED);

      const stored = secureStoreData.get(GREETINGS_CACHE_KEY);
      expect(new TextEncoder().encode(stored ?? '').length).toBeLessThanOrEqual(2048);
      expect(loadCachedGreetings()).toEqual(CACHED);
    });
  });
});
