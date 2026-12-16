import type { TrainingPain, TrainingSessionDetail } from '@murphy/shared';
import { SchedulableTriggerInputTypes } from 'expo-notifications';

import { NEXT_MORNING_CATEGORY, type NotifierDeps } from './notifier';
import { REMINDERS_CHANNEL } from './plan';

/**
 * The notification of the next morning (#335): after a session where a followed pain was noted,
 * the phone asks the morning after how it feels — « Mieux », « Pareil » or « Moins bien ». The
 * answer goes through the offline queue of the reminders (`respond.ts`, `queue.ts`). Scheduled
 * only once the server took the feeling (`TrainingFeeling`): it refuses (409) an answer for a
 * session not done or a pain not noted during it.
 */

/**
 * The hour it rings at, in the phone's zone. The design wants it adjustable: there is no settings
 * screen of the training yet, so it stays this constant until one exists.
 */
const NEXT_MORNING_TIME = { hour: 8, minute: 15 } as const;

/** The stable identifier of the notification of a pain after a session: scheduled again, it
 * replaces the previous one. */
function nextMorningKey(sessionId: string, painId: string): string {
  return `next-morning:${sessionId}:${painId}`;
}

/** A day `YYYY-MM-DD`: its year, its month counted from 0, its date. */
function dayParts(day: string): [number, number, number] {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return [year, month - 1, date];
}

/** The instant of an hour of a day on the phone's clock; the month counted from 0, the day may
 * overflow into the next month. */
export type LocalTime = (
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
) => number;

/** The phone's clock, its summer time included. */
const phoneTime: LocalTime = (year, monthIndex, day, hour, minute) =>
  new Date(year, monthIndex, day, hour, minute).getTime();

/**
 * When it rings: at 8:15 the day after the session, on the phone's clock — a feeling given after
 * midnight still rings that morning. Once that morning has passed, `null` (#357): the question
 * is about the morning after the session, never another one — and a notification that already
 * rang is never scheduled again.
 */
export function nextMorningAt(
  sessionDay: string,
  now: number,
  localTime: LocalTime = phoneTime,
): number | null {
  const { hour, minute } = NEXT_MORNING_TIME;
  const [year, monthIndex, date] = dayParts(sessionDay);
  const rings = localTime(year, monthIndex, date + 1, hour, minute);
  return rings > now ? rings : null;
}

/**
 * The texts: the zone of the pain as the owner named it, and the session — « hier » when it was
 * the day before the ring, its date otherwise. The mock-up's title, « Ton genou ce matin ? »,
 * would need the zone's gender: the zone comes first instead, which reads right for any zone.
 */
export function nextMorningContent(
  zone: string,
  sessionDay: string,
  ringsAt: number,
): { title: string; body: string } {
  const session = new Date(...dayParts(sessionDay));
  const ring = new Date(ringsAt);
  const dayBefore = new Date(ring.getFullYear(), ring.getMonth(), ring.getDate() - 1);
  const when =
    dayBefore.getTime() === session.getTime()
      ? 'd’hier'
      : `du ${new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' }).format(session)}`;
  return {
    title: `${zone} : ce matin ?`,
    body: `Après la séance ${when} : comme d’habitude, mieux ou moins bien ?`,
  };
}

/**
 * Schedules one notification per pain noted during the session — each answer is the one of a
 * pain — and cancels those of this session whose pain is no longer noted (a feeling corrected).
 * The morning after the session passed, nothing is scheduled, and what is left of this session
 * is cancelled. A pain the list does not know is left out: its zone is missing for the text.
 */
export async function scheduleNextMorning(
  { notifications }: NotifierDeps,
  session: Pick<TrainingSessionDetail, 'id' | 'day' | 'painsDuring'>,
  pains: readonly Pick<TrainingPain, 'id' | 'zone'>[],
  now: number,
): Promise<void> {
  const ringsAt = nextMorningAt(session.day, now);
  const noted = new Set(ringsAt === null ? [] : session.painsDuring.map((pain) => pain.painId));
  for (const entry of await notifications.getAllScheduledNotificationsAsync()) {
    const data = entry.request.content.data;
    if (typeof data !== 'object' || data === null) continue;
    const { murphy, painId, sessionId } = data as Record<string, unknown>;
    if (
      murphy === 'training-morning' &&
      sessionId === session.id &&
      typeof painId === 'string' &&
      !noted.has(painId)
    ) {
      await notifications.cancelScheduledNotificationAsync(entry.identifier);
    }
  }
  if (ringsAt === null) return;
  for (const { painId } of session.painsDuring) {
    const pain = pains.find((one) => one.id === painId);
    if (pain === undefined) continue;
    await notifications.scheduleNotificationAsync({
      identifier: nextMorningKey(session.id, painId),
      content: {
        ...nextMorningContent(pain.zone, session.day, ringsAt),
        data: { murphy: 'training-morning', painId, sessionId: session.id },
        categoryIdentifier: NEXT_MORNING_CATEGORY,
      },
      trigger: {
        type: SchedulableTriggerInputTypes.DATE,
        date: ringsAt,
        channelId: REMINDERS_CHANNEL,
      },
    });
  }
}
