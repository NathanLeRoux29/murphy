import { greetingsApi } from '../api';
import { failureOf } from '../api/errors';
import { localDateOf } from '../format/greetings';
import { useSettingsStore } from '../settings/store';
import { useConversationStore } from '../state/conversations';

import { saveCachedGreetings } from './cache';

/** The number of the last read started: two background reads may overlap (two visits in a row). */
let readsStarted = 0;

/** The number of the last read whose answer was written: older answers are out of date. */
let lastWrittenRead = 0;

/**
 * The number of the last read that settled the check, a success or an `offline` failure: an older
 * read that answers afterwards reports nothing, or a stale verdict — « dodo » for a visit the
 * server answered after — would overwrite the freshest one.
 */
let lastSettledRead = 0;

/**
 * The writes of the cache, one after the other in the order the answers came: two answers may
 * both be worth writing (the newest read started before the older one answered), and the write
 * order, not the timing of each write, decides what the cache keeps.
 */
let writeQueue: Promise<void> = Promise.resolve();

/**
 * The refresh of the personalized greetings (#264), at each visit of the opening screen: it reads
 * today's greetings from the server and puts them in the phone's cache, for the next visit only —
 * the phrase on screen is already drawn, and it never changes.
 *
 * The read is also the server check of the screen (#298), on the greetings client's short delay
 * (`GREETINGS_TIMEOUT_MS`, 3 s): a successful read says the server answers (`reportSuccess`),
 * a failure as `offline` that it does not (`reportFailure`), so the screen shows « Murphy fait
 * dodo » and any later successful call brings the normal phrase back. Any other failure — a
 * refused code, a refused date, an unreadable answer — stays silent here: it proves nothing about
 * reaching the server, and a background task must not open Réglages. The same holds without
 * settings: nothing is read, and an unknown server is not an unreachable one.
 */
export async function refreshGreetings(): Promise<void> {
  if (useSettingsStore.getState().settings == null) return;
  const read = ++readsStarted;
  const date = localDateOf(new Date());
  let greetings: Awaited<ReturnType<typeof greetingsApi.list>>['greetings'];
  try {
    ({ greetings } = await greetingsApi.list(date));
  } catch (error) {
    // Only the read answers the check: a failure as `offline` says the server is unreachable,
    // and any other failure stays silent here — it proves nothing about reaching the server.
    // A read older than the last one that settled says nothing either: its answer is out of
    // date. The original error is dropped: nothing else of a background read shows on the screen.
    const failure = failureOf(error);
    if (failure.kind === 'offline' && read > lastSettledRead) {
      lastSettledRead = read;
      useConversationStore.getState().reportFailure(failure, null);
    }
    return;
  }
  if (read > lastSettledRead) {
    lastSettledRead = read;
    useConversationStore.getState().reportSuccess();
  }
  // The decision happens at the time of the write, in the queue: an answer that arrived while
  // a newer one was still being written is out of date by then, and must not write. A write
  // that fails is outside the check: the server answered, the cache just stays as it is.
  const write = writeQueue.then(async () => {
    if (read <= lastWrittenRead) return;
    await saveCachedGreetings({ date, greetings });
    lastWrittenRead = read;
  });
  writeQueue = write.catch(() => undefined);
  try {
    await write;
  } catch {
    // The next read writes again over it.
  }
}
