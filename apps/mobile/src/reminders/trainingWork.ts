import { SchedulableTriggerInputTypes } from 'expo-notifications';

import type { NotifierDeps } from './notifier';
import { REMINDERS_CHANNEL } from './plan';

/**
 * The end of a set done in time (#407): the short sound and the vibration of the « Rappels »
 * channel, scheduled at the start of the set so that it rings with the screen asleep too. One at
 * a time: a new set replaces it, a set stopped before its end removes it.
 */

/** The stable identifier of the ring, and the mark of its data. */
const WORK_RING = 'training-work';

/** What the set timed gives the ring: its exercise, its number, how long it lasts. */
interface RungSet {
  name: string;
  setNumber: number;
  seconds: number;
}

export async function cancelWorkRing({ notifications }: NotifierDeps): Promise<void> {
  for (const entry of await notifications.getAllScheduledNotificationsAsync()) {
    const data: unknown = entry.content.data;
    if (typeof data !== 'object' || data === null) continue;
    const { murphy } = data as Record<string, unknown>;
    if (murphy === WORK_RING) {
      await notifications.cancelScheduledNotificationAsync(entry.identifier);
    }
  }
}

export async function scheduleWorkRing(
  deps: NotifierDeps,
  set: RungSet,
  at: number,
): Promise<void> {
  await cancelWorkRing(deps);
  await deps.notifications.scheduleNotificationAsync({
    identifier: WORK_RING,
    content: {
      title: `${set.name} : série ${String(set.setNumber)} finie`,
      body: `${String(set.seconds)} s tenues.`,
      data: { murphy: WORK_RING },
    },
    trigger: { type: SchedulableTriggerInputTypes.DATE, date: at, channelId: REMINDERS_CHANNEL },
  });
}
