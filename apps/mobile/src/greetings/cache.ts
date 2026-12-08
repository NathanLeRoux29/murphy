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
 * The cached greetings, or `null` when there is nothing (or nothing readable). The read is
 * synchronous, like the settings': the draw happens at once, without a loading state.
 */
export function loadCachedGreetings(): CachedGreetings | null {
  let value: unknown;
  try {
    value = SecureStore.getItem(GREETINGS_CACHE_KEY);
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

/** Writes the greetings of a day to the cache, to be drawn at the next visit of the screen. */
export async function saveCachedGreetings(cached: CachedGreetings): Promise<void> {
  await SecureStore.setItemAsync(GREETINGS_CACHE_KEY, JSON.stringify(cached));
}
