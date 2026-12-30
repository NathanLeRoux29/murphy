import { currentSettings } from '../api';
import type { ApiClientDeps } from '../api/client';
import { failureOf } from '../api/errors';
import { fetch } from '../api/fetch';
import { createTrainingClient, type TrainingClient } from '../api/training';
import { phoneClock } from '../format/training';
import { useConversationStore } from '../state/conversations';
import { weekCopy, type WeekCopy } from './weekCopy';

/**
 * The training without the network (#463, part A). The state « hors connexion » is the app's own
 * (`connectivity`, the one of « Murphy fait dodo »): a read of the training that does not reach
 * the server marks it, the first answer clears it.
 */

/** The failures of a read that got an HTTP answer all the same (a proxy's error page, say). */
const answered = new WeakSet<object>();

/**
 * A read of the training (`read`, given its own client), whose outcome the shared state is told,
 * then given as is: an answer (an error one included) says the server is reachable; a request
 * that never reached it, that it is not. An unreadable answer proves nothing (a login page of a
 * Wi-Fi, say). An HTTP answer without the server's envelope (a 502 of a proxy) is a failure
 * `offline` for the whole app (« Murphy fait dodo »), but not for the training: the copy is not
 * read for it, and the shared state is left as it is.
 */
export function readTraining<T>(read: (api: TrainingClient) => Promise<T>): Promise<T> {
  return readReported(createTrainingClient, read);
}

/**
 * The same read for another page kept on the phone (the week of meals, #600): `create` makes the
 * client of its routes, `read` uses it.
 */
export async function readReported<C, T>(
  create: (deps: ApiClientDeps) => C,
  read: (api: C) => Promise<T>,
): Promise<T> {
  const seen = { answer: false };
  const api = create({
    getSettings: currentSettings,
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      seen.answer = true;
      return response;
    },
  });
  const store = useConversationStore.getState();
  let value: T;
  try {
    value = await read(api);
  } catch (error) {
    const { kind } = failureOf(error);
    if (kind === 'offline' && seen.answer && typeof error === 'object' && error !== null) {
      answered.add(error);
    } else if (kind === 'offline') {
      store.reportFailure({ kind }, null);
    } else if (kind !== 'invalid-response') {
      store.reportSuccess();
    }
    throw error;
  }
  store.reportSuccess();
  return value;
}

/** Whether `error` is a request that did not reach the server (`readTraining`). */
export function isOffline(error: unknown): boolean {
  return (
    failureOf(error).kind === 'offline' &&
    !(typeof error === 'object' && error !== null && answered.has(error))
  );
}

/**
 * The copy of the week as the screens show it without the network: today and the hour are the
 * phone's, the server's being those of when it was kept. `null` without a copy.
 */
export async function keptWeek(now: Date = new Date()): Promise<WeekCopy | null> {
  const copy = await weekCopy.read();
  if (copy === null) return null;
  return { ...copy, active: { ...copy.active, ...phoneClock(now) } };
}
