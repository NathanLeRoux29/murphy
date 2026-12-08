import { greetingSchema, type Greeting } from '@murphy/shared';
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
 * The storage's own limit for one value, in bytes: the cache stays well under it (fifteen short
 * phrases), and a server that answered more keeps as many phrases as fit, rather than nothing.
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

/**
 * What a cached value must look like: a day and the server's greeting list. Anything else — an
 * older app's leftovers, a hand-edited value — counts as an empty cache.
 */
const cachedGreetingsSchema = z.object({
  date: z.string().min(1),
  greetings: z.array(greetingSchema),
});

/**
 * The size of `value` in bytes, over-estimated on purpose: a character beyond ASCII counts 3
 * bytes (2 in UTF-8, 3 for a few rare ones), one beyond the basic plane 4. The cache is trimmed
 * on this count, so a real value can only be smaller than the one kept.
 */
function utf8BytesOf(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    bytes += code > 0xffff ? 4 : code > 0x7f ? 3 : 1;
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
  const cached = cachedGreetingsSchema.safeParse(parsed);
  return cached.success ? cached.data : null;
}

/**
 * Writes the greetings of a day to the cache, to be drawn at the next visit of the screen. A
 * batch too long for the storage keeps its first phrases, the ones a too-long value would drop
 * are few: a phrase fits in about 150 bytes, the limit in a dozen of them.
 */
export async function saveCachedGreetings(cached: CachedGreetings): Promise<void> {
  let kept = 0;
  let value = '';
  while (kept <= cached.greetings.length) {
    const candidate = JSON.stringify({
      date: cached.date,
      greetings: cached.greetings.slice(0, kept),
    });
    if (utf8BytesOf(candidate) > MAX_CACHE_BYTES) break;
    value = candidate;
    kept += 1;
  }
  // A phrase fits in far less than the limit: at least one is always kept. `value` holds the
  // longest list that fits — `kept - 1` phrases — or nothing at all if even the empty cache
  // could not be written, which cannot happen at this size.
  await SecureStore.setItemAsync(GREETINGS_CACHE_KEY, value, OPTIONS);
}
