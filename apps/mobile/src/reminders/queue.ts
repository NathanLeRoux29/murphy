import { z } from 'zod';

/**
 * The queue of the actions pressed on the notifications while the server was out of reach: a
 * « Fait », a report or an « Arrêter » wait here, persisted on the phone like the other local
 * values, and replayed at each synchronisation. The routes they call are idempotent, so a
 * replayed action already taken answers the same result instead of applying twice.
 */

/** One action pressed on a notification, waiting to be sent to the server. `queuedAt` is the
 * moment it was pressed, set when it enters the file. `refusedAt` is the moment the server first
 * answered without taking the action — never set by an out-of-reach try: the seven-day expiry
 * below counts from it, so an action the server never refused stays queued. Actions of a file
 * written by an older version of the app carry none of these, and never expire. */
export type QueuedAction =
  | {
      kind: 'reminder-done';
      reminderId: string;
      dueAt: string;
      queuedAt?: number | undefined;
      refusedAt?: number | undefined;
    }
  | {
      kind: 'reminder-snooze';
      reminderId: string;
      minutes: 10 | 60;
      dueAt: string;
      queuedAt?: number | undefined;
      refusedAt?: number | undefined;
    }
  | {
      kind: 'timer-cancel';
      timerId: string;
      queuedAt?: number | undefined;
      refusedAt?: number | undefined;
    }
  | TrainingSetAction
  | TrainingRunAction
  | TrainingMorningAction
  | TrainingFeedbackAction;

/**
 * A set of a training session ticked while the server was out of reach (#331): sent again as it
 * is — the server replaces a set of the same exercise and number, so a replay never counts it
 * twice. `at` is the moment it was ticked. Moves, postponements and skips never come here: a
 * postponement replayed would push the session two weeks away.
 */
export interface TrainingSetAction {
  kind: 'training-set';
  sessionId: string;
  sessionExerciseId: string;
  setNumber: number;
  reps: number | null;
  loadKg: number | null;
  durationSeconds: number | null;
  at: string;
  queuedAt?: number | undefined;
  refusedAt?: number | undefined;
}

/**
 * The run noted on « Ma sortie » while the server was out of reach (#332): sent again as it is —
 * the server replaces the run of a session, so a replay never notes it twice. A run noted again
 * for the same session replaces the one queued.
 */
export interface TrainingRunAction {
  kind: 'training-run';
  sessionId: string;
  distanceMeters: number | null;
  durationSeconds: number;
  elevationGainMeters: number | null;
  intervalsDone: number | null;
  note: string | null;
  queuedAt?: number | undefined;
  refusedAt?: number | undefined;
}

/**
 * The answer pressed on the notification of the next morning (#335): how a pain noted during a
 * session feels the morning after. Sent again as it is — the server replaces the answer of the
 * same pain and session, so a replay never counts it twice. A new answer for the same pain and
 * session replaces the one queued. `at` is the moment it was pressed. Counted with the training
 * (#350): it is the follow-up of a session, and must not push out a reminder.
 */
interface TrainingMorningAction {
  kind: 'training-morning';
  painId: string;
  sessionId: string;
  value: 'better' | 'same' | 'worse';
  at: string;
  queuedAt?: number | undefined;
  refusedAt?: number | undefined;
}

/**
 * The feeling given at the end of a session while the server was out of reach (#463): the
 * difficulty, the form, the note and the pains during. Sent again as it is, with `at`, the moment
 * it was given — the server replaces the feeling of a session, so a replay never counts it twice.
 * A feeling given again for the same session replaces the one queued.
 */
export interface TrainingFeedbackAction {
  kind: 'training-feedback';
  sessionId: string;
  difficulty: number;
  form: 'tired' | 'normal' | 'fresh';
  note: string | null;
  pains: { painId: string; value: number }[];
  /**
   * The names of the pains noted, by id, kept on the phone only: the note of the next morning
   * names them even when the list of the pains cannot be read at the replay.
   */
  zones?: Record<string, string> | undefined;
  at: string;
  queuedAt?: number | undefined;
  refusedAt?: number | undefined;
}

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
    refusedAt: z.number().optional(),
  }),
  z.object({
    kind: z.literal('reminder-snooze'),
    reminderId: z.string(),
    minutes: z.union([z.literal(10), z.literal(60)]),
    dueAt: z.string(),
    queuedAt: z.number().optional(),
    refusedAt: z.number().optional(),
  }),
  z.object({
    kind: z.literal('timer-cancel'),
    timerId: z.string(),
    queuedAt: z.number().optional(),
    refusedAt: z.number().optional(),
  }),
  z.object({
    kind: z.literal('training-set'),
    sessionId: z.string(),
    sessionExerciseId: z.string(),
    setNumber: z.number(),
    reps: z.number().nullable(),
    loadKg: z.number().nullable(),
    durationSeconds: z.number().nullable(),
    at: z.string(),
    queuedAt: z.number().optional(),
    refusedAt: z.number().optional(),
  }),
  z.object({
    kind: z.literal('training-run'),
    sessionId: z.string(),
    distanceMeters: z.number().nullable(),
    durationSeconds: z.number(),
    elevationGainMeters: z.number().nullable(),
    intervalsDone: z.number().nullable(),
    note: z.string().nullable(),
    queuedAt: z.number().optional(),
    refusedAt: z.number().optional(),
  }),
  z.object({
    kind: z.literal('training-morning'),
    painId: z.string(),
    sessionId: z.string(),
    value: z.enum(['better', 'same', 'worse']),
    at: z.string(),
    queuedAt: z.number().optional(),
    refusedAt: z.number().optional(),
  }),
  z.object({
    kind: z.literal('training-feedback'),
    sessionId: z.string(),
    difficulty: z.number(),
    form: z.enum(['tired', 'normal', 'fresh']),
    note: z.string().nullable(),
    pains: z.array(z.object({ painId: z.string(), value: z.number() })),
    zones: z.record(z.string(), z.string()).optional(),
    at: z.string(),
    queuedAt: z.number().optional(),
    refusedAt: z.number().optional(),
  }),
]);

const storedQueueSchema = z.array(storedActionSchema);

/**
 * Whether two queued actions speak of the same thing: the same occurrence of the same reminder,
 * the same timer, or the same set of the same exercise of a session.
 */
function sameOccurrence(left: QueuedAction, right: QueuedAction): boolean {
  if (left.kind === 'training-feedback' || right.kind === 'training-feedback') {
    return (
      left.kind === 'training-feedback' &&
      right.kind === 'training-feedback' &&
      left.sessionId === right.sessionId
    );
  }
  if (left.kind === 'training-morning' || right.kind === 'training-morning') {
    return (
      left.kind === 'training-morning' &&
      right.kind === 'training-morning' &&
      left.painId === right.painId &&
      left.sessionId === right.sessionId
    );
  }
  if (left.kind === 'training-run' || right.kind === 'training-run') {
    return (
      left.kind === 'training-run' &&
      right.kind === 'training-run' &&
      left.sessionId === right.sessionId
    );
  }
  if (left.kind === 'training-set' || right.kind === 'training-set') {
    return (
      left.kind === 'training-set' &&
      right.kind === 'training-set' &&
      left.sessionExerciseId === right.sessionExerciseId &&
      left.setNumber === right.setNumber
    );
  }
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
      return (
        known.kind === 'timer-cancel' || isTraining(known) || known.reminderId !== action.reminderId
      );
    }
    return !sameOccurrence(known, action);
  });
  return [...kept, action];
}

/**
 * What a send did, as the replay reads it: `done` — the server took the action, so it leaves
 * the queue; `gone` — the server refused it for good (a request it cannot accept, a reminder
 * deleted, a conflicting state — the action is abandoned, and it must not ring a stand-in), so it
 * leaves the queue as well; `refused` —
 * the server answered without taking it (a refused access code, too many requests, a failure of
 * its own, an unreadable answer), so the action waits, and the seven-day count runs from the
 * first such answer; `unreachable` — the server said nothing (out of reach), the action waits
 * and the count does not run.
 */
export type SendOutcome = 'done' | 'gone' | 'refused' | 'unreachable';

/**
 * An action the server refused is abandoned after this long: a 401 would otherwise replay it at
 * every synchronisation, up to the queue's caps each time, for an occurrence that is long past
 * anyway. The count starts at the server's first answer that is not « out of reach »
 * (`refusedAt`); an action the server never refused stays queued, under the queue's caps.
 */
const QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Sends every queued action to the server, in order, and gives back the ones that stayed: those
 * the server answered without taking wait for the next synchronisation — dated by the first
 * refusal, and abandoned without being sent once the count passes seven days — and those the
 * server never answered stay undated. A failure of the sender itself is caught: the action
 * stays queued, the replay goes on with the next one.
 */
export async function replayActions(
  queue: readonly QueuedAction[],
  send: (action: QueuedAction) => Promise<SendOutcome>,
  now: () => number = () => Date.now(),
): Promise<QueuedAction[]> {
  const horizon = now() - QUEUE_TTL_MS;
  const remaining: QueuedAction[] = [];
  for (const action of queue) {
    if (typeof action.refusedAt === 'number' && action.refusedAt < horizon) continue;
    let outcome: SendOutcome;
    try {
      outcome = await send(action);
    } catch {
      outcome = 'unreachable';
    }
    if (outcome === 'done' || outcome === 'gone') continue;
    remaining.push(
      outcome === 'refused' && action.refusedAt === undefined
        ? { ...action, refusedAt: now() }
        : action,
    );
  }
  return remaining;
}

/**
 * The most actions of the reminders and timers the queue holds: beyond that, the oldest leave
 * first — the queue stays bounded on a phone that stays offline for a long time, at the cost of
 * the oldest presses.
 */
const QUEUE_LIMIT = 50;

/**
 * The most actions of the training (ticked sets, « Ma sortie », the feelings, the answers of the
 * next morning)
 * the queue holds, counted apart from the reminders (#350): the largest session, 20 exercises ×
 * 20 sets, fits whole offline.
 */
const TRAINING_QUEUE_LIMIT = 400;

/** Whether the action is one of the training's (#350): counted apart, shown on its screens. */
export function isTraining(
  action: QueuedAction,
): action is
  TrainingSetAction | TrainingRunAction | TrainingMorningAction | TrainingFeedbackAction {
  return (
    action.kind === 'training-set' ||
    action.kind === 'training-run' ||
    action.kind === 'training-morning' ||
    action.kind === 'training-feedback'
  );
}

/**
 * Keeps at most the last `QUEUE_LIMIT` actions of the reminders and timers and the last
 * `TRAINING_QUEUE_LIMIT` actions of the training, in the order they were pressed: within each
 * group the oldest ones leave first, and an action of one group never pushes out one of the
 * other.
 */
export function capQueue(queue: readonly QueuedAction[]): QueuedAction[] {
  const training = queue.filter(isTraining).length;
  // How many of the oldest actions of each group still have to leave, counted down as they go.
  let trainingExcess = training - TRAINING_QUEUE_LIMIT;
  let reminderExcess = queue.length - training - QUEUE_LIMIT;
  return queue.filter((action) => {
    if (isTraining(action)) {
      trainingExcess -= 1;
      return trainingExcess < 0;
    }
    reminderExcess -= 1;
    return reminderExcess < 0;
  });
}

/** Writes the queue to the phone's storage. */
export async function stringifyQueue(
  storage: QueueStorage,
  queue: readonly QueuedAction[],
): Promise<void> {
  await storage.set(JSON.stringify(queue));
}

/**
 * Saves the queue, without touching the phone's storage for nothing: an empty queue that has no
 * file yet does not create one (a synchronisation at rest writes nothing), and an unchanged value
 * is not written again.
 */
export async function saveQueue(
  storage: QueueStorage,
  queue: readonly QueuedAction[],
): Promise<void> {
  if (queue.length === 0 && storage.get() === null) return;
  const stored = JSON.stringify(queue);
  if (stored !== storage.get()) await stringifyQueue(storage, queue);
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
