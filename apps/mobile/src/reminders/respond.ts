import {
  mergeAction,
  parseQueue,
  replayActions,
  stringifyQueue,
  type QueuedAction,
  type QueueStorage,
} from './queue';

/**
 * What a touch on a notification asks: the body opens the Rappels page; a button acts without
 * opening the app — sent to the server as soon as it can be reached, queued otherwise — and the
 * notification is closed. The data read here are the ones the app itself put on the
 * notification, so a foreign notification is left alone.
 */

/** What the handling of one touch needs: open the page, act, close the notification. */
export interface RespondDeps {
  /** Opens the Rappels page (`/reminders`). */
  openPage(): void;
  /** Sends the action now, or queues it (`act` below). The title is the notification's own. */
  act(action: QueuedAction, meta?: { title?: string }): Promise<void>;
  /** Closes the notification that was touched. */
  dismiss(notificationId: string): Promise<void>;
}

/** The shape of a response the app reads: the subset of `expo-notifications`' one. */
export interface ResponseLike {
  actionIdentifier?: string | null;
  notification: {
    request: { identifier: string; content: { data?: unknown; title?: string | null } };
  };
}

/** The reminder the data speak of, when they are the app's own and complete. */
function reminderOfData(data: unknown): { reminderId: string; dueAt: string } | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, reminderId, dueAt } = data as Record<string, unknown>;
  return murphy === 'reminder' && typeof reminderId === 'string' && typeof dueAt === 'string'
    ? { reminderId, dueAt }
    : undefined;
}

/** The timer the data speak of, when they are the app's own and complete. */
function timerOfData(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, timerId } = data as Record<string, unknown>;
  return murphy === 'timer' && typeof timerId === 'string' ? timerId : undefined;
}

/**
 * Handles one touch on a notification: a button sends its action and closes the notification,
 * the body opens the page. Answers what was done, for the tests.
 */
export async function respondToData(
  data: unknown,
  actionIdentifier: string | null | undefined,
  deps: RespondDeps,
  notificationId = '',
  title?: string,
): Promise<'opened' | 'acted' | 'ignored'> {
  const reminder = reminderOfData(data);
  if (reminder !== undefined) {
    if (
      actionIdentifier === 'done' ||
      actionIdentifier === 'snooze10' ||
      actionIdentifier === 'snooze60'
    ) {
      await deps.act(
        actionIdentifier === 'done'
          ? { kind: 'reminder-done', reminderId: reminder.reminderId, dueAt: reminder.dueAt }
          : {
              kind: 'reminder-snooze',
              reminderId: reminder.reminderId,
              minutes: actionIdentifier === 'snooze10' ? 10 : 60,
              dueAt: reminder.dueAt,
            },
        typeof title === 'string' ? { title } : undefined,
      );
      if (notificationId !== '') await deps.dismiss(notificationId);
      return 'acted';
    }
    deps.openPage();
    return 'opened';
  }
  const timerId = timerOfData(data);
  if (timerId !== undefined) {
    if (actionIdentifier === 'stop') {
      await deps.act({ kind: 'timer-cancel', timerId });
      if (notificationId !== '') await deps.dismiss(notificationId);
      return 'acted';
    }
    deps.openPage();
    return 'opened';
  }
  return 'ignored';
}

/** Handles one response of `expo-notifications`, with the notification's own identifier. */
export function respondToResponse(
  response: ResponseLike,
  deps: RespondDeps,
): Promise<'opened' | 'acted' | 'ignored'> {
  return respondToData(
    response.notification.request.content.data,
    response.actionIdentifier,
    deps,
    response.notification.request.identifier,
    response.notification.request.content.title ?? undefined,
  );
}

/**
 * Sends an action pressed on a notification right away, and queues it when the server is out of
 * reach: the queue is merged (the last action wins), replayed, and what stays is saved. A report
 * the server could not take gets a local stand-in: a notification rings at now + the report's
 * minutes, and the next synchronisation replaces it with the occurrence the server holds.
 */
export async function act(
  action: QueuedAction,
  deps: {
    queueStorage: QueueStorage;
    send: (queued: QueuedAction) => Promise<boolean>;
    now?: () => number;
    offlineSnooze?: (
      standIn: { reminderId: string; minutes: 10 | 60 },
      ringsAt: number,
    ) => Promise<void>;
  },
): Promise<void> {
  const merged = mergeAction(parseQueue(deps.queueStorage), action);
  const remaining = await replayActions(merged, deps.send);
  if (action.kind === 'reminder-snooze' && remaining.includes(action)) {
    await deps.offlineSnooze?.(
      { reminderId: action.reminderId, minutes: action.minutes },
      (deps.now ?? (() => Date.now()))() + action.minutes * 60_000,
    );
  }
  await stringifyQueue(deps.queueStorage, remaining);
}
