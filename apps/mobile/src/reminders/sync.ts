import type { RemindersClient } from '../api/reminders';

import { ApiError } from '../api/errors';
import { applyPlan, planFromPhone, type NotificationsModule } from './notifier';
import { desiredNotifications, type DesiredNotification } from './plan';
import {
  capQueue,
  parseQueue,
  replayActions,
  stringifyQueue,
  type QueuedAction,
  type QueueStorage,
} from './queue';

/**
 * The synchronisation of the scheduled notifications with the server: at the start-up, at the
 * return to the foreground, after a reply of Murphy's, after an action of the Rappels page. It
 * replays the queued actions first (so that what the server reads is up to date), reads the
 * reminders and the timers, and aligns what the phone carries. Every failure is swallowed: a
 * synchronisation that fails leaves the phone as it was, and waits for the next one.
 */

/** The subset of `expo-notifications`' permissions the synchronisation reads. */
export interface PermissionModule {
  getPermissionsAsync(): Promise<{ granted: boolean; status: string; canAskAgain: boolean }>;
  requestPermissionsAsync(): Promise<{ granted: boolean; status: string; canAskAgain: boolean }>;
}

/** The permission's state, as the Rappels page shows it. */
export type PermissionState = 'unknown' | 'granted' | 'denied';

export interface SyncDeps {
  reminders: RemindersClient;
  notifications: NotificationsModule;
  /** The storage of the offline queue (`reminders/queue.ts`). */
  queueStorage: QueueStorage;
  /** The storage of the « permission already asked » mark. */
  markStorage: QueueStorage;
  permissions: PermissionModule;
  now(): number;
  /** Told how the permission stands, for the Rappels page. */
  onPermission(state: PermissionState): void;
}

/**
 * Whether the server could not take the action and never will: a reminder or occurrence it no
 * longer knows (a request it cannot accept, 400; a reminder gone, 404; a conflicting state,
 * 409). Everything else — out of reach, refused access, too many requests, a failure of the
 * server itself, an unreadable answer — is kept: the next synchronisation tries again.
 */
function isRefusedForGood(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.failure.kind === 'server' &&
    [400, 404, 409].includes(error.failure.status)
  );
}

/** The state the permission's answer tells, read like the Rappels page shows it. */
function permissionStateOf(answer: { granted: boolean; canAskAgain: boolean }): PermissionState {
  if (answer.granted) return 'granted';
  return answer.canAskAgain ? 'unknown' : 'denied';
}

/**
 * The sender of the queued actions: `true` once the server took the action or will never take
 * it (a reminder gone, a request it cannot accept, a conflicting state — the action is then
 * abandoned), `false` when it could not be taken and may be later (the action waits).
 */
export function senderOf(deps: SyncDeps): (action: QueuedAction) => Promise<boolean> {
  return async (action) => {
    try {
      if (action.kind === 'reminder-done')
        await deps.reminders.doneReminder(action.reminderId, action.dueAt);
      else if (action.kind === 'reminder-snooze') {
        await deps.reminders.snoozeReminder(action.reminderId, action.minutes, action.dueAt);
      } else await deps.reminders.cancelTimer(action.timerId);
      return true;
    } catch (error) {
      return isRefusedForGood(error);
    }
  };
}

/** Sends every queued action to the server; the out-of-reach ones stay queued, at most 50. */
async function replayQueue(deps: SyncDeps): Promise<void> {
  const queue = parseQueue(deps.queueStorage);
  const remaining = capQueue(await replayActions(queue, senderOf(deps)));
  if (remaining.length !== queue.length) await stringifyQueue(deps.queueStorage, remaining);
}

/** Asks the permission once, when something rings and no answer was ever given. */
async function askPermissionOnce(deps: SyncDeps, somethingRings: boolean): Promise<void> {
  const status = await deps.permissions.getPermissionsAsync();
  deps.onPermission(permissionStateOf(status));
  if (!somethingRings || status.granted || !status.canAskAgain) return;
  if (deps.markStorage.get() !== null) return;
  await deps.markStorage.set('true');
  deps.onPermission(permissionStateOf(await deps.permissions.requestPermissionsAsync()));
}

/** What the synchronisation aligns, when the server could be read. */
async function readPlan(deps: SyncDeps): Promise<DesiredNotification[] | undefined> {
  try {
    const [reminders, timers] = await Promise.all([
      deps.reminders.listReminders(),
      deps.reminders.listTimers(),
    ]);
    return desiredNotifications(reminders, timers, deps.now());
  } catch {
    // Out of reach or unreadable: the phone keeps what it has, the next synchronisation will see.
    return undefined;
  }
}

/** One synchronisation, from the queued actions to the aligned notifications. */
export async function syncReminders(deps: SyncDeps): Promise<void> {
  await replayQueue(deps);
  const desired = await readPlan(deps);
  await askPermissionOnce(deps, desired !== undefined && desired.length > 0);
  if (desired === undefined) return;
  await applyPlan(deps, await planFromPhone(deps, desired));
}

/**
 * One synchronisation at a time: an app that wakes up, receives a reply of Murphy's and comes
 * back to the foreground in the same breath asks for several. A synchronisation asked while one
 * runs does not stack: one single re-run happens after the one in flight, so the file is replayed
 * against the freshest state without reading the server twice for nothing. The actions pressed on
 * the notifications (`act` of `reminders/respond.ts`) run behind the same lock, so a replay in
 * flight can never overwrite a queue that was just written.
 */
export interface ReminderSync {
  /** Runs a synchronisation, or asks for exactly one re-run after the one in flight. */
  sync(): Promise<void>;
  /** Runs a job once no synchronisation is in flight anymore, and alone. */
  locked<T>(job: () => Promise<T>): Promise<T>;
}

export function createReminderSync(deps: SyncDeps): ReminderSync {
  const state = { running: false, rerunAsked: false };
  let tail: Promise<void> = Promise.resolve();
  // lus par des fonctions : TypeScript resserre une variable `let` lue après une `await`,
  // ce qui cacherait une relance demandée pendant la course.
  const rerunAsked = (): boolean => state.rerunAsked;

  function sync(): Promise<void> {
    if (state.running) {
      state.rerunAsked = true;
      return tail;
    }
    state.running = true;
    state.rerunAsked = false;
    const done = (async () => {
      try {
        await syncReminders(deps);
        while (rerunAsked()) {
          state.rerunAsked = false;
          await syncReminders(deps);
        }
      } finally {
        state.running = false;
      }
    })();
    tail = done.then(
      () => undefined,
      () => undefined,
    );
    return tail;
  }

  function locked<T>(job: () => Promise<T>): Promise<T> {
    const result = tail.then(job, job);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return { sync, locked };
}
