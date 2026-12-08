import { greetingsApi } from '../api';
import { localDateOf } from '../format/greetings';

import { saveCachedGreetings } from './cache';

/** The number of the last read started: two background reads may overlap (two visits in a row). */
let readsStarted = 0;

/** The number of the last read whose answer was written: older answers are out of date. */
let lastWrittenRead = 0;

/**
 * The writes of the cache, one after the other in the order the answers came: two answers may
 * both be worth writing (the newest read started before the older one answered), and the write
 * order, not the timing of each write, decides what the cache keeps.
 */
let writeQueue: Promise<void> = Promise.resolve();

/**
 * The background refresh of the personalized greetings (#264): it reads today's greetings from
 * the server and puts them in the phone's cache, for the next visit of the opening screen only —
 * the phrase on screen is already drawn, and it never changes.
 *
 * A background task through and through: nothing is shown, nothing is reported, and a failure —
 * the server unreachable, no settings saved, an unreadable answer — leaves the cache as it is.
 */
export async function refreshGreetings(): Promise<void> {
  const read = ++readsStarted;
  try {
    const date = localDateOf(new Date());
    const { greetings } = await greetingsApi.list(date);
    // The decision happens at the time of the write, in the queue: an answer that arrived while
    // a newer one was still being written is out of date by then, and must not write.
    const write = writeQueue.then(async () => {
      if (read <= lastWrittenRead) return;
      await saveCachedGreetings({ date, greetings });
      lastWrittenRead = read;
    });
    writeQueue = write.catch(() => undefined);
    await write;
  } catch {
    // The original error is dropped: nothing of a background read shows on the screen.
  }
}
