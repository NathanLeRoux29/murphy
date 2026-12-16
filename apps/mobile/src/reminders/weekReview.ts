import {
  DEFAULT_TRAINING_REVIEW_TIME,
  DEFAULT_TRAINING_REVIEW_WEEKDAY,
  type TrainingActiveProgramResponse,
  type TrainingProfile,
  type TrainingProgram,
} from '@murphy/shared';
import { SchedulableTriggerInputTypes } from 'expo-notifications';

import type { NotifierDeps } from './notifier';
import { REMINDERS_CHANNEL } from './plan';

/**
 * The notification of the review of the week (#336): a local notification repeated every week, at
 * the day and hour of the review the profile holds (Sunday at 19:00 by default). Touched, it opens
 * the conversation of the week and launches the review there (`openTrainingTurn`). It rings only
 * while a program runs: none, archived or past its last day, it is cancelled.
 */

/** When the review rings: the day of the week (`0` is Sunday) and the hour `HH:MM`. */
export interface WeekReview {
  weekday: number;
  time: string;
}

/** The stable identifier: scheduled again, it replaces the previous one. */
const WEEK_REVIEW_KEY = 'week-review';

/** The mark of the app's own notification of the review, in its data. */
const WEEK_REVIEW_MARK = 'training-review';

const DAY_MS = 86_400_000;

/** The last day of a program, `YYYY-MM-DD`: its start plus its weeks, less a day. */
function lastDayOf(program: Pick<TrainingProgram, 'startDay' | 'weeks'>): string {
  const start = Date.parse(`${program.startDay}T00:00:00.000Z`);
  return new Date(start + (program.weeks * 7 - 1) * DAY_MS).toISOString().slice(0, 10);
}

/**
 * When the review rings, `null` when it must not: no program, an archived one, or one past its
 * last day (`today` is the server's day). Without a profile, the review by default.
 */
export function weekReviewOf(
  active: {
    program: Pick<TrainingProgram, 'status' | 'startDay' | 'weeks'> | null;
    today: TrainingActiveProgramResponse['today'];
  },
  profile: Pick<TrainingProfile, 'reviewWeekday' | 'reviewTime'> | null,
): WeekReview | null {
  const { program, today } = active;
  if (program?.status !== 'active' || today > lastDayOf(program)) return null;
  return {
    weekday: profile?.reviewWeekday ?? DEFAULT_TRAINING_REVIEW_WEEKDAY,
    time: profile?.reviewTime ?? DEFAULT_TRAINING_REVIEW_TIME,
  };
}

/** The review a scheduled notification's data speak of, when they are the app's own. */
function reviewOfData(data: unknown): WeekReview | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, weekday, time } = data as Record<string, unknown>;
  return murphy === WEEK_REVIEW_MARK && typeof weekday === 'number' && typeof time === 'string'
    ? { weekday, time }
    : undefined;
}

/**
 * Aligns the phone on the review: nothing done when the same one is already scheduled alone under
 * its identifier; otherwise every notification of the review leaves, and the one wanted, if any,
 * is scheduled — a change of the day or the hour never leaves two.
 */
export async function alignWeekReview(
  { notifications }: NotifierDeps,
  review: WeekReview | null,
): Promise<void> {
  const scheduled = (await notifications.getAllScheduledNotificationsAsync()).flatMap((entry) => {
    const found = reviewOfData(entry.request.content.data);
    return found === undefined ? [] : [{ identifier: entry.identifier, review: found }];
  });
  const [only] = scheduled;
  if (
    review !== null &&
    scheduled.length === 1 &&
    only?.identifier === WEEK_REVIEW_KEY &&
    only.review.weekday === review.weekday &&
    only.review.time === review.time
  ) {
    return;
  }
  for (const { identifier } of scheduled) {
    await notifications.cancelScheduledNotificationAsync(identifier);
  }
  if (review === null) return;
  const [hour = 0, minute = 0] = review.time.split(':').map(Number);
  await notifications.scheduleNotificationAsync({
    identifier: WEEK_REVIEW_KEY,
    content: {
      title: 'Le bilan de ta semaine',
      body: 'Touche pour que Murphy fasse le point et te propose la suite.',
      data: { murphy: WEEK_REVIEW_MARK, weekday: review.weekday, time: review.time },
    },
    trigger: {
      type: SchedulableTriggerInputTypes.WEEKLY,
      // expo-notifications compte les jours de 1 (dimanche) à 7 (samedi).
      weekday: review.weekday + 1,
      hour,
      minute,
      channelId: REMINDERS_CHANNEL,
    },
  });
}
