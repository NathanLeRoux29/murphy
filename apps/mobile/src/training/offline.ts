import { failureOf } from '../api/errors';
import { phoneClock } from '../format/training';
import { useConversationStore } from '../state/conversations';
import { weekCopy, type WeekCopy } from './weekCopy';

/**
 * The training without the network (#463, part A). The state « hors connexion » is the app's own
 * (`connectivity`, the one of « Murphy fait dodo »): a read of the training that does not reach
 * the server marks it, the first answer clears it.
 */

/**
 * Tells the shared state what became of `read`, and gives its outcome as is: an answer (an error
 * one included) says the server is reachable; a request that never reached it, that it is not. An
 * unreadable answer proves nothing (a login page of a Wi-Fi, say).
 */
export async function reported<T>(read: Promise<T>): Promise<T> {
  const store = useConversationStore.getState();
  let value: T;
  try {
    value = await read;
  } catch (error) {
    const { kind } = failureOf(error);
    if (kind === 'offline') store.reportFailure({ kind }, null);
    else if (kind !== 'invalid-response') store.reportSuccess();
    throw error;
  }
  store.reportSuccess();
  return value;
}

/** Whether `error` is a request that did not reach the server. */
export function isOffline(error: unknown): boolean {
  return failureOf(error).kind === 'offline';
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
