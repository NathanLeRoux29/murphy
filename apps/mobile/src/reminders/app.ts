import * as ExpoNotifications from 'expo-notifications';
import { router } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import * as TaskManager from 'expo-task-manager';
import { Alert, AppState, Platform } from 'react-native';

import { remindersApi } from '../api';
import { ensureCategories, ensureChannels, type NotificationsModule } from './notifier';
import { REMINDERS_CHANNEL, reminderKey } from './plan';
import { act, respondToResponse, type RespondDeps, type ResponseLike } from './respond';
import {
  askReminderPermissions,
  createReminderSync,
  senderOf,
  type PermissionModule,
  type SyncDeps,
} from './sync';
import { setRemindersExactAlarm, setRemindersPermission } from './state';
import { offlineSnoozeContent, permissionExplanation } from './texts';

/**
 * The app's own wiring of the reminders' notifications: the real module of `expo-notifications`,
 * the real client and the real storages, put together once. The screens and the layout only call
 * `startReminders`, `syncAppReminders` and `handleInitialResponse`.
 */

const QUEUE_KEY = 'murphy.reminders.queue';
const ASKED_KEY = 'murphy.reminders.asked';

/** Same storage options as the settings (`settings/storage.ts`): this phone only. */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** A storage over `expo-secure-store`: an unreadable value reads as absent. */
function secureStorage(key: string): {
  get(): string | null;
  set(value: string): Promise<void>;
} {
  return {
    get: () => {
      try {
        const value = SecureStore.getItem(key, OPTIONS);
        return typeof value === 'string' ? value : null;
      } catch {
        return null;
      }
    },
    set: (value) => SecureStore.setItemAsync(key, value, OPTIONS),
  };
}

/** The real module, read through the subset the app uses. */
const notifications = ExpoNotifications as unknown as NotificationsModule;
const permissions = ExpoNotifications as unknown as PermissionModule;

/** Everything one synchronisation needs, wired to the real app. */
const baseDeps: SyncDeps = {
  reminders: remindersApi,
  notifications,
  queueStorage: secureStorage(QUEUE_KEY),
  markStorage: secureStorage(ASKED_KEY),
  permissions,
  now: () => Date.now(),
  isForeground: () => AppState.currentState === 'active',
  explain: () =>
    new Promise((resolve) => {
      Alert.alert(
        'Notifications',
        permissionExplanation,
        [
          {
            text: 'Continuer',
            onPress: () => {
              resolve(true);
            },
          },
          {
            text: 'Plus tard',
            style: 'cancel',
            onPress: () => {
              resolve(false);
            },
          },
        ],
        { cancelable: false },
      );
    }),
  onPermission: setRemindersPermission,
  onExactAlarm: setRemindersExactAlarm,
};

/** The ask the Rappels page leads: the app's own word, then the system's dialogs. */
/** Les alarmes exactes ne se demandent que sur Android ; ailleurs, elles sont d'emblée accordées. */
const syncDeps: SyncDeps =
  Platform.OS === 'android' ? { ...baseDeps, exactAlarm: permissions } : baseDeps;

export function askRemindersPermission(): Promise<void> {
  return askReminderPermissions(syncDeps, { explicit: true });
}

/** The one synchronisation at a time, shared by the app and the touches on the notifications. */
const runner = createReminderSync(syncDeps);

/**
 * The stand-in of a report pressed while the server was out of reach: a notification rings at
 * `ringsAt`, carrying the reminder's identity so the next synchronisation replaces it with the
 * occurrence the server holds.
 */
async function scheduleSnoozeStandIn(
  standIn: { reminderId: string; minutes: 10 | 60 },
  ringsAt: number,
  title?: string,
): Promise<void> {
  const dueAt = new Date(ringsAt).toISOString();
  const content = offlineSnoozeContent(title, ringsAt);
  await notifications.scheduleNotificationAsync({
    identifier: reminderKey(standIn.reminderId, dueAt, content.title, content.body),
    content: {
      title: content.title,
      body: content.body,
      data: {
        murphy: 'reminder',
        reminderId: standIn.reminderId,
        dueAt,
        title: content.title,
        body: content.body,
      },
      categoryIdentifier: 'rappel',
    },
    trigger: {
      type: ExpoNotifications.SchedulableTriggerInputTypes.DATE,
      date: ringsAt,
      channelId: REMINDERS_CHANNEL,
    },
  });
}

/** What a touch on a notification does, wired to the real app. */
export function respondDeps(): RespondDeps {
  return {
    openPage: () => {
      router.push('/reminders');
    },
    act: async (action, meta) => {
      await runner.locked(() =>
        act(action, {
          queueStorage: syncDeps.queueStorage,
          send: senderOf(syncDeps),
          offlineSnooze: (standIn, ringsAt) => scheduleSnoozeStandIn(standIn, ringsAt, meta?.title),
        }),
      );
      // L'action est prise en compte (envoyée, en file, ou de secours sonnée) : la
      // synchronisation suit, et remplace la sonnerie de secours par l'occurrence du serveur.
      void syncAppReminders();
    },
    dismiss: (id) => ExpoNotifications.dismissNotificationAsync(id),
  };
}

/**
 * The task of the buttons when the app is dead: Android triggers it headless, and the bundle runs
 * from the top — so the task is defined at module load (`TaskManager.defineTask` below), then
 * registered at start-up. It reads what it needs from the app's own wiring; the touch on the
 * *body* of a notification opens the app instead and is answered by the initial response.
 */
const RESPONSE_TASK = 'murphy-reminders-response';

/** Whether the payload of the task is a touch on a notification, read loosely. */
function responseOfTask(payload: unknown): ResponseLike | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const { actionIdentifier, notification } = payload as Partial<ResponseLike>;
  if (typeof actionIdentifier !== 'string') return undefined;
  if (notification == null) return undefined;
  if (typeof notification.request !== 'object') return undefined;
  // Le toucher du corps ouvre l'appli : la réponse initiale le traite, la tâche passe.
  if (actionIdentifier === ExpoNotifications.DEFAULT_ACTION_IDENTIFIER) return undefined;
  return payload as ResponseLike;
}

export async function handleResponseTask(payload: unknown): Promise<number> {
  const response = responseOfTask((payload as { data?: unknown } | null)?.data);
  if (response === undefined) return ExpoNotifications.BackgroundNotificationTaskResult.NoData;
  await respondToResponse(response, respondDeps()).catch(() => {
    // Comme partout : une touche dont l'action a échoué reste en file, rien à dire ici.
  });
  return ExpoNotifications.BackgroundNotificationTaskResult.NewData;
}

TaskManager.defineTask(RESPONSE_TASK, (body) => handleResponseTask(body));

let started = false;

/**
 * The one-time start: the channels, the categories of the buttons, the behaviour when a
 * notification arrives while the app is on the fore (shown, with its sound), and the handling of
 * the touches on the notifications while the app is alive.
 */
export function startReminders(): void {
  if (started) return;
  started = true;
  void ensureChannels({ notifications });
  void ensureCategories({ notifications });
  ExpoNotifications.setNotificationHandler({
    handleNotification: () =>
      Promise.resolve({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
  });
  void ExpoNotifications.registerTaskAsync(RESPONSE_TASK);
  // The listener only serves the foreground: in the background or dead, the task above acts.
  ExpoNotifications.addNotificationResponseReceivedListener((response) => {
    if (AppState.currentState !== 'active') return;
    void respondToResponse(response, respondDeps()).catch(() => {
      // A touch whose action failed stays queued: nothing to answer to the user here.
    });
  });
}

/** One synchronisation of the scheduled notifications with the server. Never throws: a failure of
 * the synchronisation is its own business, and is answered at the next one. */
export async function syncAppReminders(): Promise<void> {
  try {
    await runner.sync();
  } catch {
    // Jamais au propriétaire : la synchronisation suivante refera l'essai.
  }
}

/**
 * The response the app was opened by, when it was (a touch on the body of a notification while
 * it was not running): the touch is handled once the screens are ready.
 */
export function handleInitialResponse(): void {
  const response = ExpoNotifications.getLastNotificationResponse();
  if (response == null) return;
  void respondToResponse(response, respondDeps()).catch(() => {
    // Like the listener: nothing to answer to the user here.
  });
  // Answered once: the remembered response is cleared, so nothing reads it again.
  ExpoNotifications.clearLastNotificationResponse();
}
