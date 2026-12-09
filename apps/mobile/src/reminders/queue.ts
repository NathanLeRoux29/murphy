import { z } from 'zod';

/**
 * The queue of the actions pressed on the notifications while the server was out of reach: a
 * « Fait », a report or an « Arrêter » wait here, persisted on the phone like the other local
 * values, and replayed at each synchronisation. The routes they call are idempotent, so a
 * replayed action already taken answers the same result instead of applying twice.
 */

/** One action pressed on a notification, waiting to be sent to the server. */
export type QueuedAction =
  | { kind: 'reminder-done'; reminderId: string; dueAt: string }
  | { kind: 'reminder-snooze'; reminderId: string; minutes: 10 | 60; dueAt: string }
  | { kind: 'timer-cancel'; timerId: string };

/** How the queue is kept on the phone: the settings' storage (`settings/storage.ts`). */
export interface QueueStorage {
  get(): string | null;
  set(value: string): Promise<void>;
}

/** What a stored queue may look like: anything else reads as an empty one. */
const storedActionSchema: z.ZodType<QueuedAction> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reminder-done'), reminderId: z.string(), dueAt: z.string() }),
  z.object({
    kind: z.literal('reminder-snooze'),
    reminderId: z.string(),
    minutes: z.union([z.literal(10), z.literal(60)]),
    dueAt: z.string(),
  }),
  z.object({ kind: z.literal('timer-cancel'), timerId: z.string() }),
]);

const storedQueueSchema = z.array(storedActionSchema);

/** Whether two queued actions speak of the same occurrence of the same reminder. */
function sameOccurrence(left: QueuedAction, right: QueuedAction): boolean {
  if (left.kind === 'timer-cancel' || right.kind === 'timer-cancel') {
    return (
      left.kind === 'timer-cancel' &&
      right.kind === 'timer-cancel' &&
      left.timerId === right.timerId
    );
  }
  return left.reminderId === right.reminderId && left.dueAt === right.dueAt;
}

/**
 * Adds an action to the queue, the last one said winning: a « Fait » replaces a report of the
 * same occurrence, « Dans 1 h » replaces « Dans 10 min », and one « Arrêter » per timer is
 * enough. A « Fait » also clears the pending reports of the same reminder, whatever their
 * occurrence: the reminder is done, its pending snoozes have no reason to ring. The actions of
 * the other reminders and of the other timers are kept.
 */
export function mergeAction(queue: readonly QueuedAction[], action: QueuedAction): QueuedAction[] {
  const kept = queue.filter((known) => {
    if (action.kind === 'reminder-done') {
      return known.kind === 'timer-cancel' || known.reminderId !== action.reminderId;
    }
    return !sameOccurrence(known, action);
  });
  return [...kept, action];
}

/**
 * Sends every queued action to the server, in order, and gives back the ones that stayed: those
 * the server refused (out of reach) wait for the next synchronisation. A failure of the sender
 * itself is caught: the action stays queued, the replay goes on with the next one.
 */
export async function replayActions(
  queue: readonly QueuedAction[],
  send: (action: QueuedAction) => Promise<boolean>,
): Promise<QueuedAction[]> {
  const remaining: QueuedAction[] = [];
  for (const action of queue) {
    let sent: boolean;
    try {
      sent = await send(action);
    } catch {
      sent = false;
    }
    if (!sent) remaining.push(action);
  }
  return remaining;
}

/**
 * The most actions the queue holds: beyond that, the oldest leave first — the queue stays
 * bounded on a phone that stays offline for a long time, at the cost of the oldest presses.
 */
export const QUEUE_LIMIT = 50;

/** Keeps at most the last `QUEUE_LIMIT` actions: the oldest ones leave first. */
export function capQueue(queue: readonly QueuedAction[]): QueuedAction[] {
  return queue.length <= QUEUE_LIMIT ? [...queue] : queue.slice(-QUEUE_LIMIT);
}

/** Writes the queue to the phone's storage. */
export async function stringifyQueue(
  storage: QueueStorage,
  queue: readonly QueuedAction[],
): Promise<void> {
  await storage.set(JSON.stringify(queue));
}

/**
 * The queued actions, or an empty queue when nothing is stored or the stored value is unreadable:
 * an old app's leftovers or a hand-edited value never break the synchronisation.
 */
export function parseQueue(storage: QueueStorage): QueuedAction[] {
  const value = storage.get();
  if (typeof value !== 'string') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  const read = storedQueueSchema.safeParse(parsed);
  return read.success ? read.data : [];
}
