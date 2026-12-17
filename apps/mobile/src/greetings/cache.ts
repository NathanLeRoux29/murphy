import { greetingSchema, type Greeting, type GreetingPeriod } from '@murphy/shared';
import * as SecureStore from 'expo-secure-store';
import { z } from 'zod';

/**
 * The phone's cache of the personalized greetings (#264): what `GET /greetings` answered last,
 * kept with its day, like the other local settings (`settings/storage.ts`). Read synchronously,
 * so that the opening screen's draw never waits for anything; a background refresh writes it for
 * the next visit only.
 */

export const GREETINGS_CACHE_KEY = 'murphy.greetings';

/**
 * The storage's own limit for one value, in bytes. An ordinary batch fits with room to spare; a
 * server that answered more keeps one phrase per moment at least, the extra dropped fairly
 * (round after round, from the fullest moment), rather than nothing.
 */
const MAX_CACHE_BYTES = 2048;

/** Same storage options as the settings (`settings/storage.ts`): this phone only. */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** The greetings of one day: the day asked of the server, and what it answered. */
export interface CachedGreetings {
  /** The day the greetings were prepared for, `AAAA-MM-JJ`. */
  date: string;
  /** The greetings of the server's answer, as the shared schema reads them. */
  greetings: Greeting[];
}

/** The short keys of the stored form, one per period of the server's schema. */
const PERIOD_OF_KEY = {
  m: 'morning',
  i: 'midday',
  a: 'afternoon',
  e: 'evening',
  x: 'night',
} as const satisfies Record<string, GreetingPeriod>;

type CacheKey = keyof typeof PERIOD_OF_KEY;

const KEY_OF_PERIOD: Record<GreetingPeriod, CacheKey> = {
  morning: 'm',
  midday: 'i',
  afternoon: 'a',
  evening: 'e',
  night: 'x',
};

/** One stored phrase: its title, then its second line. */
const phraseSchema = z.tuple([z.string(), z.string()]);

/**
 * What a stored value must look like: the day, then the phrases of each moment as `title,
 * subtitle` pairs. Anything else — an older app's leftovers, a hand-edited value — counts as an
 * empty cache; the phrases themselves are checked once back in the server's shape.
 */
const compactSchema = z.object({
  d: z.string().min(1),
  m: z.array(phraseSchema),
  i: z.array(phraseSchema),
  a: z.array(phraseSchema),
  e: z.array(phraseSchema),
  x: z.array(phraseSchema),
});

/** What the phrases must still be once back in the server's shape. */
const cachedGreetingsSchema = z.object({
  date: z.string().min(1),
  greetings: z.array(greetingSchema),
});

/** The stored pairs of a moment, back as the server sent them. */
function expand(key: CacheKey, phrases: readonly [string, string][]): Greeting[] {
  const period = PERIOD_OF_KEY[key];
  return phrases.map(([title, subtitle]) => ({ period, title, subtitle }));
}

/**
 * The exact size of `value` in bytes, as UTF-8 counts it: 1 byte to 127, 2 to 2047 (the accented
 * letters), 3 to 65 535 (the French punctuation `’` and `…`), 4 beyond.
 */
function utf8BytesOf(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * The cached greetings, or `null` when there is nothing (or nothing readable). The read is
 * synchronous, like the settings': the draw happens at once, without a loading state.
 */
export function loadCachedGreetings(): CachedGreetings | null {
  let value: unknown;
  try {
    value = SecureStore.getItem(GREETINGS_CACHE_KEY, OPTIONS);
  } catch {
    // The original error is dropped: an unreadable cache is an empty one.
    return null;
  }
  if (typeof value !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  const compact = compactSchema.safeParse(parsed);
  if (!compact.success) return null;
  const greetings = (Object.keys(PERIOD_OF_KEY) as CacheKey[]).flatMap((key) =>
    expand(key, compact.data[key]),
  );
  const cached = cachedGreetingsSchema.safeParse({ date: compact.data.d, greetings });
  return cached.success ? cached.data : null;
}

/**
 * Writes the greetings of a day to the cache, to be drawn at the next visit of the screen. The
 * stored form is compact — the day, then `title, subtitle` pairs per moment — so that an ordinary
 * batch fits whole. A batch too long for the storage loses its extra phrases fairly, one at a
 * time from the fullest moment, and never empties one: every moment keeps at least one phrase. When
 * even one phrase per moment does not fit, nothing is written: the cache keeps its last value.
 */
export async function saveCachedGreetings(cached: CachedGreetings): Promise<void> {
  const groups: Record<CacheKey, [string, string][]> = { m: [], i: [], a: [], e: [], x: [] };
  for (const greeting of cached.greetings) {
    groups[KEY_OF_PERIOD[greeting.period]].push([greeting.title, greeting.subtitle]);
  }
  const serialize = (): string => JSON.stringify({ d: cached.date, ...groups });
  let value = serialize();
  while (utf8BytesOf(value) > MAX_CACHE_BYTES) {
    const fullest = (Object.keys(PERIOD_OF_KEY) as CacheKey[]).reduce((a, b) =>
      groups[b].length > groups[a].length ? b : a,
    );
    // Never empty a moment: when one phrase each is still too long, nothing is written and the
    // cache stays as it is.
    if (groups[fullest].length <= 1) return;
    groups[fullest].pop();
    value = serialize();
  }
  await SecureStore.setItemAsync(GREETINGS_CACHE_KEY, value, OPTIONS);
}
