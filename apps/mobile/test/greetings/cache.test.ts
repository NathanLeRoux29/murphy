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
    expect(loadCachedGreetings()?.date).toBe(CACHED.date);
    expect(loadCachedGreetings()?.greetings).toEqual(CACHED.greetings);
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
    ['jour absent', '{"m":[],"i":[],"a":[],"e":[],"x":[]}'],
    ['groupes absents', '{"d":"2026-12-08"}'],
    ['groupe pas une liste', '{"d":"2026-12-08","m":"liste","i":[],"a":[],"e":[],"x":[]}'],
    ['phrase illisible', '{"d":"2026-12-08","m":[[42,"x"]],"i":[],"a":[],"e":[],"x":[]}'],
    ['paire incomplète', '{"d":"2026-12-08","m":[["titre seul"]],"i":[],"a":[],"e":[],"x":[]}'],
    [
      'l’ancien format {date, greetings}',
      '{"date":"2026-12-08","greetings":[{"period":"morning","title":"Salut !","subtitle":"On y va ?"}]}',
    ],
    [
      'phrase trop longue',
      `{"d":"2026-12-08","m":[["${'é'.repeat(46)}","x"]],"i":[],"a":[],"e":[],"x":[]}`,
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
    /** The longest phrases the shared schema allows, with the accents of French. */
    function longestPhrases(): CachedGreetings {
      const title = 'éàîç’…'.repeat(7); // 42 caractères, sous la limite des 45
      const subtitle = 'éàîç’…'.repeat(14).slice(0, 80); // 80 caractères exactement
      return {
        date: '2026-12-08',
        greetings: (['morning', 'midday', 'afternoon', 'evening', 'night'] as const).flatMap(
          (period) => [1, 2, 3].map(() => ({ period, title, subtitle })),
        ),
      };
    }

    it('un lot ordinaire est gardé en entier', async () => {
      // Trois phrases pour chacun des cinq moments, comme le serveur les prépare.
      const greetings = (['morning', 'midday', 'afternoon', 'evening', 'night'] as const).flatMap(
        (period) =>
          [1, 2, 3].map((index) => ({
            period,
            title: `Phrase ${String(index)} pour ce moment`,
            subtitle: 'De quoi veux-tu parler ?',
          })),
      );
      await saveCachedGreetings({ date: '2026-12-08', greetings });

      const stored = secureStoreData.get(GREETINGS_CACHE_KEY);
      expect(new TextEncoder().encode(stored ?? '').length).toBeLessThanOrEqual(2048);
      expect(loadCachedGreetings()?.greetings).toEqual(greetings);
    });

    it('un lot aux longueurs maximales est coupé équitablement, jamais un moment en entier', async () => {
      const longest = longestPhrases();

      await saveCachedGreetings(longest);

      const stored = secureStoreData.get(GREETINGS_CACHE_KEY);
      expect(new TextEncoder().encode(stored ?? '').length).toBeLessThanOrEqual(2048);
      const loaded = loadCachedGreetings();
      expect(loaded?.date).toBe(longest.date);
      expect(loaded?.greetings.length).toBeLessThan(longest.greetings.length);
      for (const period of ['morning', 'midday', 'afternoon', 'evening', 'night'] as const) {
        // Chaque moment garde au moins une phrase : aucune période ne disparaît du tirage.
        expect(
          loaded?.greetings.filter((greeting) => greeting.period === period).length,
        ).toBeGreaterThanOrEqual(1);
      }
    });

    it('n’écrit rien quand une seule phrase par moment dépasse encore la limite', async () => {
      await saveCachedGreetings(CACHED);
      const before = secureStoreData.get(GREETINGS_CACHE_KEY);
      // Des emoji de 4 octets aux longueurs maximales : même une phrase par moment dépasse 2048 octets.
      const emoji = {
        date: '2026-12-09',
        greetings: (['morning', 'midday', 'afternoon', 'evening', 'night'] as const).flatMap(
          (period) =>
            [1, 2, 3].map(() => ({
              period,
              title: '🏋'.repeat(45),
              subtitle: '😀'.repeat(80),
            })),
        ),
      };
      for (const greeting of emoji.greetings) {
        expect(greetingSchema.safeParse(greeting).success).toBe(true);
      }

      await saveCachedGreetings(emoji);

      expect(secureStoreData.get(GREETINGS_CACHE_KEY)).toBe(before);
      expect(loadCachedGreetings()).toEqual(CACHED);
    });

    it('garde toutes les phrases quand elles tiennent sous la limite', async () => {
      await saveCachedGreetings(CACHED);

      const stored = secureStoreData.get(GREETINGS_CACHE_KEY);
      expect(new TextEncoder().encode(stored ?? '').length).toBeLessThanOrEqual(2048);
      expect(loadCachedGreetings()).toEqual(CACHED);
    });
  });
});
