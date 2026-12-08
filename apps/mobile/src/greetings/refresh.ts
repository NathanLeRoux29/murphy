import { greetingsApi } from '../api';
import { localDateOf } from '../format/greetings';

import { saveCachedGreetings } from './cache';

/**
 * The background refresh of the personalized greetings (#264): it reads today's greetings from
 * the server and puts them in the phone's cache, for the next visit of the opening screen only —
 * the phrase on screen is already drawn, and it never changes.
 *
 * A background task through and through: nothing is shown, nothing is reported, and a failure —
 * the server unreachable, no settings saved, an unreadable answer — leaves the cache as it is.
 */
export async function refreshGreetings(): Promise<void> {
  try {
    const date = localDateOf(new Date());
    const { greetings } = await greetingsApi.list(date);
    await saveCachedGreetings({ date, greetings });
  } catch {
    // The original error is dropped: nothing of a background read shows on the screen.
  }
}
