import type { TrainingPain, TrainingSessionDetail } from '@murphy/shared';
import { SchedulableTriggerInputTypes } from 'expo-notifications';

import { NEXT_MORNING_CATEGORY, type NotifierDeps } from './notifier';
import { REMINDERS_CHANNEL } from './plan';

/**
 * The notification of the next morning (#335): after a session where a followed pain was noted,
 * the phone asks the morning after how it feels — « Mieux », « Pareil » or « Moins bien ». The
 * answer goes through the offline queue of the reminders (`respond.ts`, `queue.ts`). Touched, or
 * answered « Moins bien », it opens the session's discussion, where Murphy asks how the pains are
 * (#528). Scheduled
 * only once the server took the feeling (`TrainingFeeling`): it refuses (409) an answer for a
 * session not done or a pain not noted during it.
 */

/**
 * The hour it rings at, in the phone's zone. The design wants it adjustable: there is no settings
 * screen of the training yet, so it stays this constant until one exists.
 */
const NEXT_MORNING_TIME = { hour: 8, minute: 15 } as const;

/**
 * The stable identifier of the notification of a session (#435): scheduled again, it replaces the
 * previous one. Before, each pain had its own (`next-morning:<session>:<pain>`): those are
 * cancelled as the session's notification is scheduled.
 */
function nextMorningKey(sessionId: string): string {
  return `next-morning:${sessionId}`;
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
 * A zone after the first in the title: its first letter lowered (« Genou et épaule »), unless its
 * first word is written in capitals (« ATM », « L5-S1 »).
 */
function inTitle(zone: string): string {
  const [head = ''] = zone.split(/\s/);
  if (head !== head.toLowerCase() && head === head.toUpperCase()) return zone;
  const [first = ''] = zone;
  return first.toLowerCase() + zone.slice(first.length);
}

/**
 * The texts: the zones of the pains as the owner named them, and the session — « hier » when it
 * was the day before the ring, its date otherwise. The mock-up's title, « Ton genou ce matin ? »,
 * would need the zone's gender: the zones come first instead, which reads right for any zone.
 * Several pains share one notification (#435): the body says the answer is for all of them.
 */
export function nextMorningContent(
  zones: readonly string[],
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
  const [first = '', ...others] = zones;
  const named = [first, ...others.map(inTitle)];
  // « et » avant la dernière : une zone peut porter sa propre virgule (« Genou droit, sous la
  // rotule »), une liste toute en virgules ne se lirait plus.
  const last = named.pop() ?? '';
  const list = named.length === 0 ? last : `${named.join(', ')} et ${last}`;
  return {
    title: `${list} : ce matin ?`,
    body:
      others.length === 0
        ? `Après la séance ${when} : comme d’habitude, mieux ou moins bien ?`
        : `Après la séance ${when}, pour ces douleurs : comme d’habitude, mieux ou moins bien ?`,
  };
}

/**
 * Schedules one notification for the session (#435), naming every pain noted during it: its
 * buttons answer for all of them. Cancels what else of this session is scheduled — the former
 * notifications of one pain each, or the session's own when no pain is left (a feeling
 * corrected). The morning after the session passed, nothing is scheduled, and what is left of
 * this session is cancelled. A pain the list does not know is left out: its zone is missing for
 * the text.
 */
export async function scheduleNextMorning(
  { notifications }: NotifierDeps,
  session: Pick<TrainingSessionDetail, 'id' | 'day' | 'painsDuring'>,
  pains: readonly Pick<TrainingPain, 'id' | 'zone'>[],
  now: number,
): Promise<void> {
  const ringsAt = nextMorningAt(session.day, now);
  // Une douleur notée deux fois n'est citée, et ne reçoit de réponse, qu'une fois.
  const named = [...new Set(session.painsDuring.map(({ painId }) => painId))].flatMap((painId) => {
    const pain = pains.find((one) => one.id === painId);
    return pain === undefined ? [] : [pain];
  });
  const key = ringsAt === null || named.length === 0 ? null : nextMorningKey(session.id);
  for (const entry of await notifications.getAllScheduledNotificationsAsync()) {
    const data = entry.content.data;
    if (typeof data !== 'object' || data === null) continue;
    const { murphy, sessionId } = data as Record<string, unknown>;
    // La notification de la séance, reprogrammée ci-dessous, se remplace d'elle-même.
    if (murphy === 'training-morning' && sessionId === session.id && entry.identifier !== key) {
      await notifications.cancelScheduledNotificationAsync(entry.identifier);
    }
  }
  if (key === null || ringsAt === null) return;
  await notifications.scheduleNotificationAsync({
    identifier: key,
    content: {
      ...nextMorningContent(
        named.map((pain) => pain.zone),
        session.day,
        ringsAt,
      ),
      data: {
        murphy: 'training-morning',
        painIds: named.map((pain) => pain.id),
        sessionId: session.id,
      },
      categoryIdentifier: NEXT_MORNING_CATEGORY,
    },
    trigger: {
      type: SchedulableTriggerInputTypes.DATE,
      date: ringsAt,
      channelId: REMINDERS_CHANNEL,
    },
  });
}
