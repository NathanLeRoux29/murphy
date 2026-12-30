import {
  AndroidAudioContentType,
  AndroidAudioUsage,
  AndroidImportance,
  SchedulableTriggerInputTypes,
  type ChannelAwareTriggerInput,
  type DailyTriggerInput,
  type DateTriggerInput,
  type NotificationAction,
  type NotificationChannelInput,
  type NotificationContentInput,
  type WeeklyTriggerInput,
} from 'expo-notifications';

import {
  MEALS_COOK_ACTION,
  MEALS_LATER_ACTION,
  MEALS_PREPARE_CATEGORY,
  MEALS_PROPOSE_ACTION,
  MEALS_TONIGHT_CATEGORY,
  MEALS_WEEK_ACTION,
} from './meals';
import {
  OLD_TIMERS_CHANNEL,
  planNotifications,
  REMINDERS_CHANNEL,
  scheduledKeyOf,
  TIMERS_CHANNEL,
  type Plan,
} from './plan';

/**
 * What the app asks `expo-notifications` to ask Android, in one place: the two channels, the
 * categories of the buttons, and the application of a synchronisation's plan. The module comes
 * in as a dependency, so the tests read exactly what was asked, nothing more.
 */

/**
 * The part of `expo-notifications` the app uses. On Android, a scheduled notification's
 * `delivery: 'alarmClock'` asks for an exact alarm: reserved for the timers, whose ring must not
 * move. A reminder rings at its minute too, by the ordinary exact delivery, without the alarm
 * icon in the status bar and without replacing the phone's « next alarm ».
 */
export interface NotificationsModule {
  setNotificationChannelAsync(id: string, channel: NotificationChannelInput): Promise<unknown>;
  setNotificationCategoryAsync(id: string, actions: NotificationAction[]): Promise<unknown>;
  scheduleNotificationAsync(request: {
    /** The stable key of the occurrence: scheduling under it replaces a previous one. */
    identifier?: string;
    content: NotificationContentInput;
    /**
     * A date for the reminders, the timers and the next morning; a week for the review (#336); a
     * day for the morning briefing (#385); a channel alone, shown at once, for the important mails
     * (#443).
     */
    trigger: DateTriggerInput | WeeklyTriggerInput | DailyTriggerInput | ChannelAwareTriggerInput;
  }): Promise<string>;
  cancelScheduledNotificationAsync(id: string): Promise<void>;
  deleteNotificationChannelAsync(id: string): Promise<void>;
  /** Flat `NotificationRequest`s, as expo-notifications gives them: no `request` around. */
  getAllScheduledNotificationsAsync(): Promise<
    { identifier: string; content: { data?: unknown } }[]
  >;
}

export interface NotifierDeps {
  notifications: NotificationsModule;
}

/**
 * The two channels, created once and idempotent: « Rappels » is an ordinary notification (the
 * phone's sound and vibration, the silent mode is respected), « Minuteurs » is an alarm (maximal
 * importance, the alarm audio stream, it rings even in silent mode) with the app's own ringtone
 * of about a minute. A channel's sound can never change after its creation: the old timers'
 * channel, whose ring was the phone's default played once, is deleted at start-up.
 */
export async function ensureChannels({ notifications }: NotifierDeps): Promise<void> {
  await notifications.setNotificationChannelAsync(REMINDERS_CHANNEL, {
    name: 'Rappels',
    importance: AndroidImportance.HIGH,
    sound: 'default',
    enableVibrate: true,
  });
  await notifications.setNotificationChannelAsync(TIMERS_CHANNEL, {
    name: 'Minuteurs',
    importance: AndroidImportance.MAX,
    sound: 'minuteur_alarme.wav',
    audioAttributes: {
      usage: AndroidAudioUsage.ALARM,
      contentType: AndroidAudioContentType.SONIFICATION,
    },
  });
  await notifications.deleteNotificationChannelAsync(OLD_TIMERS_CHANNEL);
}

/** The categories of the buttons: each one acts without opening the app. */
export async function ensureCategories({ notifications }: NotifierDeps): Promise<void> {
  await notifications.setNotificationCategoryAsync('rappel', [
    {
      identifier: 'snooze10',
      buttonTitle: 'Dans 10 min',
      options: { opensAppToForeground: false },
    },
    { identifier: 'snooze60', buttonTitle: 'Dans 1 h', options: { opensAppToForeground: false } },
    { identifier: 'done', buttonTitle: 'Fait', options: { opensAppToForeground: false } },
  ]);
  await notifications.setNotificationCategoryAsync('minuteur', [
    { identifier: 'stop', buttonTitle: 'Arrêter', options: { opensAppToForeground: false } },
  ]);
  // Le lendemain matin d'une séance où une douleur a été notée (#335).
  await notifications.setNotificationCategoryAsync(NEXT_MORNING_CATEGORY, [
    { identifier: 'better', buttonTitle: 'Mieux', options: { opensAppToForeground: false } },
    { identifier: 'same', buttonTitle: 'Pareil', options: { opensAppToForeground: false } },
    // « Moins bien » ouvre l'appli : la réponse part, puis la discussion des douleurs (#528).
    {
      identifier: NEXT_MORNING_WORSE_ACTION,
      buttonTitle: 'Moins bien',
      options: { opensAppToForeground: true },
    },
  ]);
  // Les notifications de la Cuisine (#602) : « Plus tard » agit sans ouvrir l'appli, les autres
  // boutons l'ouvrent, sur la discussion, le mode cuisine ou l'onglet Semaine.
  await notifications.setNotificationCategoryAsync(MEALS_PREPARE_CATEGORY, [
    {
      identifier: MEALS_PROPOSE_ACTION,
      buttonTitle: 'Proposer',
      options: { opensAppToForeground: true },
    },
    {
      identifier: MEALS_LATER_ACTION,
      buttonTitle: 'Plus tard',
      options: { opensAppToForeground: false },
    },
  ]);
  await notifications.setNotificationCategoryAsync(MEALS_TONIGHT_CATEGORY, [
    {
      identifier: MEALS_COOK_ACTION,
      buttonTitle: 'Cuisiner',
      options: { opensAppToForeground: true },
    },
    {
      identifier: MEALS_WEEK_ACTION,
      buttonTitle: 'Voir la semaine',
      options: { opensAppToForeground: true },
    },
  ]);
}

/** The category of the buttons of the next morning's notification (#335). */
export const NEXT_MORNING_CATEGORY = 'lendemain';

/**
 * « Moins bien » on the next morning's notification: it opens the app, where the answer is sent
 * and the discussion of the pains opens (#528).
 */
export const NEXT_MORNING_WORSE_ACTION = 'worse';

/** The category of buttons that goes with a channel: the reminder's, or the timer's. */
function categoryOf(channelId: string): string {
  return channelId === REMINDERS_CHANNEL ? 'rappel' : 'minuteur';
}

/**
 * Applies a synchronisation's plan to the phone: cancels the stale ones (only the app's own,
 * never a notification of another origin) and schedules the missing ones.
 */
export async function applyPlan(deps: NotifierDeps, plan: Plan): Promise<void> {
  const { notifications } = deps;
  const scheduled = await notifications.getAllScheduledNotificationsAsync();
  const idsByKey = new Map<string, string[]>();
  for (const entry of scheduled) {
    const key = scheduledKeyOf(entry.content.data);
    if (key === undefined) continue;
    const ids = idsByKey.get(key) ?? [];
    ids.push(entry.identifier);
    idsByKey.set(key, ids);
  }
  for (const key of plan.cancel) {
    for (const id of idsByKey.get(key) ?? []) {
      await notifications.cancelScheduledNotificationAsync(id);
    }
  }
  for (const desired of plan.add) {
    // Un doublon laissé pour la même clé part d'abord ; l'ajout porte la clé comme identifiant,
    // pour qu'un scheduling concurrent se remplace au lieu de se doubler.
    for (const id of idsByKey.get(desired.key) ?? []) {
      await notifications.cancelScheduledNotificationAsync(id);
    }
    await notifications.scheduleNotificationAsync({
      identifier: desired.key,
      content: {
        title: desired.title,
        body: desired.body,
        data: desired.data,
        categoryIdentifier: categoryOf(desired.channelId),
      },
      trigger:
        desired.channelId === TIMERS_CHANNEL
          ? {
              // Seul le minuteur se déclare comme alarme : l'icône de réveil et la « prochaine
              // alarme » du téléphone sont à lui.
              type: SchedulableTriggerInputTypes.DATE,
              date: desired.date,
              channelId: desired.channelId,
              delivery: 'alarmClock',
            }
          : {
              // Un rappel part en livraison exacte ordinaire, sans icône de réveil.
              type: SchedulableTriggerInputTypes.DATE,
              date: desired.date,
              channelId: desired.channelId,
            },
    });
  }
}

/** Everything `planNotifications` needs, read from the phone itself. */
export async function planFromPhone(
  deps: NotifierDeps,
  desired: Parameters<typeof planNotifications>[0],
): Promise<Plan> {
  const scheduled = await deps.notifications.getAllScheduledNotificationsAsync();
  const keys = scheduled
    .map((entry) => scheduledKeyOf(entry.content.data))
    .filter((key) => key !== undefined);
  return planNotifications(desired, keys);
}
