import type { RemindersClient } from '../api/reminders';

import { ApiError } from '../api/errors';
import { applyPlan, planFromPhone, type NotificationsModule } from './notifier';
import { desiredNotifications, type DesiredNotification } from './plan';
import {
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

/** Whether the server could not be reached: the action then waits for the next synchronisation. */
function isOffline(error: unknown): boolean {
  return error instanceof ApiError && error.failure.kind === 'offline';
}

/** The state the permission's answer tells, read like the Rappels page shows it. */
function permissionStateOf(answer: { granted: boolean; canAskAgain: boolean }): PermissionState {
  if (answer.granted) return 'granted';
  return answer.canAskAgain ? 'unknown' : 'denied';
}

/**
 * The sender of the queued actions: `true` once the server took the action, `false` when it is
 * out of reach (the action waits) or refused for good (a reminder cancelled elsewhere: gone).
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
      return !isOffline(error);
    }
  };
}

/** Sends every queued action to the server; the out-of-reach ones stay queued. */
async function replayQueue(deps: SyncDeps): Promise<void> {
  const queue = parseQueue(deps.queueStorage);
  const remaining = await replayActions(queue, senderOf(deps));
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
