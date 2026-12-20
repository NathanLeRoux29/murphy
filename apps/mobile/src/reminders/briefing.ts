import type { BriefingSettings } from '@murphy/shared';
import { SchedulableTriggerInputTypes } from 'expo-notifications';

import type { NotifierDeps } from './notifier';
import { REMINDERS_CHANNEL } from './plan';

/**
 * The notification of the morning briefing (#385): a local notification repeated every day, at
 * the hour of the briefing's settings (07:30 by default), on the reminders' channel. It does not
 * hold the briefing: touched, it will open the conversation of the day (#386). Switched off, it is
 * cancelled.
 */

/** The stable identifier: scheduled again, it replaces the previous one. */
const BRIEFING_KEY = 'morning-briefing';

/** The mark of the app's own notification of the briefing, in its data. */
const BRIEFING_MARK = 'briefing';

/** The hour `HH:MM` a scheduled notification's data speak of, when they are the briefing's own. */
function timeOfData(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, time } = data as Record<string, unknown>;
  if (murphy !== BRIEFING_MARK) return undefined;
  // L'heure est rangée dans les données : sans elle, la notification est remise à plat.
  return typeof time === 'string' ? time : '';
}

/**
 * Aligns the phone on the briefing's settings: nothing done when the same hour is already
 * scheduled alone under its identifier; otherwise every notification of the briefing leaves, and
 * the one wanted, if switched on, is scheduled — a change of the hour never leaves two.
 */
export async function alignBriefing(
  { notifications }: NotifierDeps,
  settings: BriefingSettings,
): Promise<void> {
  const scheduled = (await notifications.getAllScheduledNotificationsAsync()).flatMap((entry) => {
    const time = timeOfData(entry.content.data);
    return time === undefined ? [] : [{ identifier: entry.identifier, time }];
  });
  const [only] = scheduled;
  if (
    settings.enabled &&
    scheduled.length === 1 &&
    only?.identifier === BRIEFING_KEY &&
    only.time === settings.time
  ) {
    return;
  }
  for (const { identifier } of scheduled) {
    await notifications.cancelScheduledNotificationAsync(identifier);
  }
  if (!settings.enabled) return;
  const [hour = 0, minute = 0] = settings.time.split(':').map(Number);
  await notifications.scheduleNotificationAsync({
    identifier: BRIEFING_KEY,
    content: {
      title: 'Briefing du matin',
      body: 'Touche pour que Murphy prépare ta journée.',
      data: { murphy: BRIEFING_MARK, time: settings.time },
    },
    trigger: {
      type: SchedulableTriggerInputTypes.DAILY,
      hour,
      minute,
      channelId: REMINDERS_CHANNEL,
    },
  });
}
