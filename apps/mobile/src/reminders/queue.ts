import { z } from 'zod';

/**
 * The queue of the actions pressed on the notifications while the server was out of reach: a
 * « Fait », a report or an « Arrêter » wait here, persisted on the phone like the other local
 * values, and replayed at each synchronisation. The routes they call are idempotent, so a
 * replayed action already taken answers the same result instead of applying twice.
 */

/** One action pressed on a notification, waiting to be sent to the server. `queuedAt` is the
 * moment it was pressed, set when it enters the file: it dates the expiry below. Actions of a
 * file written by an older version of the app carry none, and never expire. */
export type QueuedAction =
  | { kind: 'reminder-done'; reminderId: string; dueAt: string; queuedAt?: number | undefined }
  | {
      kind: 'reminder-snooze';
      reminderId: string;
      minutes: 10 | 60;
      dueAt: string;
      queuedAt?: number | undefined;
    }
  | { kind: 'timer-cancel'; timerId: string; queuedAt?: number | undefined };

/** How the queue is kept on the phone: the settings' storage (`settings/storage.ts`). */
export interface QueueStorage {
  get(): string | null;
  set(value: string): Promise<void>;
}

/** What a stored queue may look like: anything else reads as an empty one. */
const storedActionSchema: z.ZodType<QueuedAction> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('reminder-done'),
    reminderId: z.string(),
    dueAt: z.string(),
    queuedAt: z.number().optional(),
  }),
  z.object({
    kind: z.literal('reminder-snooze'),
    reminderId: z.string(),
    minutes: z.union([z.literal(10), z.literal(60)]),
    dueAt: z.string(),
    queuedAt: z.number().optional(),
  }),
  z.object({
    kind: z.literal('timer-cancel'),
    timerId: z.string(),
    queuedAt: z.number().optional(),
  }),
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
 * An action kept queued longer than this is abandoned: a 401 would otherwise replay it at every
 * synchronisation, up to 50 requests each time, for an occurrence that is long past anyway. The
 * count starts when the action was pressed (`queuedAt`); an action without one — a file written
 * by an older version of the app — is kept.
 */
const QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Sends every queued action to the server, in order, and gives back the ones that stayed: those
 * the server refused (out of reach) wait for the next synchronisation, and those queued for more
 * than seven days are abandoned without being sent. A failure of the sender itself is caught:
 * the action stays queued, the replay goes on with the next one.
 */
export async function replayActions(
  queue: readonly QueuedAction[],
  send: (action: QueuedAction) => Promise<boolean>,
  now: () => number = () => Date.now(),
): Promise<QueuedAction[]> {
  const horizon = now() - QUEUE_TTL_MS;
  const remaining: QueuedAction[] = [];
  for (const action of queue) {
    if (typeof action.queuedAt === 'number' && action.queuedAt < horizon) continue;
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
const QUEUE_LIMIT = 50;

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
