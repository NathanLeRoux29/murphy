import { nextOccurrence, type Reminder, type Timer } from '@murphy/shared';

import { reminderNotificationContent, timerNotificationContent } from './texts';

/**
 * The notifications the phone should carry, computed from what the server holds: pure, so the
 * tests can read them like a calendar. The occurrences of a repeating reminder are the ones of
 * the next thirty days, computed from the hour of the series (`seriesTime`, read in the
 * reminder's time zone) — never from `dueAt` alone, which a report or a skipped hour moves away
 * from the series. The first occurrence stays the `dueAt`; a missed one is not made up.
 */

/** The reminders and timers ring for the next thirty days, completed at each synchronisation. */
const PLANNING_HORIZON_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The most notifications the phone carries at once: Android gives an app about 500 alarms, and a
 * full file would push the next rings out. The window is the closest ones; it advances at each
 * synchronisation, since the horizon moves with `now`.
 */
const SCHEDULED_LIMIT = 400;

/**
 * The identifiers of the two channels the app creates (the names shown are « Rappels » and
 * « Minuteurs »). A channel's sound can never change after its creation: when the timer's
 * ringtone changes, its identifier changes with it, and the old channel is deleted at start-up.
 */
export const REMINDERS_CHANNEL = 'rappels';
export const TIMERS_CHANNEL = 'minuteur-alarme';
/** The identifier of the timers' channel of the app's previous versions, deleted at start-up. */
export const OLD_TIMERS_CHANNEL = 'minuteurs';

/**
 * The fingerprint of a notification's text, in its key: a reminder whose text was edited on the
 * server gets a different key, so the old notification is cancelled and the new text scheduled.
 */
function contentHash(title: string, body: string): string {
  let hash = 5381;
  for (const character of `${title}\n${body}`) {
    const code = character.codePointAt(0) ?? 0;
    hash = (hash * 33) ^ code;
    hash &= 0xffff_ffff;
  }
  return (hash >>> 0).toString(36);
}

/** The stable key of one occurrence of a reminder: the identity a synchronisation aligns on. */
export function reminderKey(
  reminderId: string,
  dueAt: string,
  title?: string,
  body?: string,
): string {
  const fingerprint =
    typeof title === 'string' && typeof body === 'string' ? `:${contentHash(title, body)}` : '';
  return `reminder:${reminderId}:${dueAt}${fingerprint}`;
}

/**
 * The stable key of a timer's notification, versioned: the first versions scheduled the timers on
 * the old channel, whose sound cannot change — a new version replaces them at the first
 * synchronisation. The key also carries the alarm's mode: exact — scheduled while the exact
 * alarms stand granted, marked `x` in the data — or not. A permission granted after the
 * scheduling changes the key, so the synchronisation reschedules the timer: the native side
 * degrades a ring to best effort while the permission is missing, and only a new scheduling
 * makes it exact again.
 */
export function timerKey(timerId: string, exact = false): string {
  return exact ? `timer:2x:${timerId}` : `timer:2:${timerId}`;
}

/**
 * The stable key of a notification already scheduled on the phone, read back from the data the
 * app itself put there: `undefined` for a notification of another origin, which a synchronisation
 * must never touch, and for damaged data. An old notification without the text's fingerprint
 * still reads: its key does not match a wanted one, so the synchronisation replaces it.
 */
export function scheduledKeyOf(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const { murphy, reminderId, dueAt, title, body, timerId, v, x } = data as Record<string, unknown>;
  if (murphy === 'reminder') {
    if (typeof reminderId !== 'string' || typeof dueAt !== 'string') return undefined;
    return typeof title === 'string' && typeof body === 'string'
      ? reminderKey(reminderId, dueAt, title, body)
      : reminderKey(reminderId, dueAt);
  }
  if (murphy === 'timer') {
    if (typeof timerId !== 'string') return undefined;
    // L'ancienne version (sans version dans les données) sonnait sur l'ancien canal : sa clé
    // l'identifie, la synchronisation la remplacera. Le mode d'alarme, marqué « x » quand il
    // est exact, fait partie de la clé : une autorisation accordée après coup reprogramme.
    if (v !== '2') return `timer:${timerId}`;
    return x === '1' ? timerKey(timerId, true) : timerKey(timerId, false);
  }
  return undefined;
}

/** One notification the phone should carry: when it rings, on which channel, what it shows. */
export interface DesiredNotification {
  /** The stable key above: the same occurrence already scheduled is not scheduled again. */
  key: string;
  /** The instant the notification rings at, in milliseconds. */
  date: number;
  channelId: string;
  title: string;
  body: string;
  /** What the buttons and the opening of the page read: the reminder or timer concerned. */
  data: Record<string, string>;
}

/** The hour of the day a series rings at, as minutes since midnight, from its `HH:mm`. */
function anchorMinutesOf(seriesTime: string): number {
  return Number(seriesTime.slice(0, 2)) * 60 + Number(seriesTime.slice(3));
}

/**
 * The instants a repeating reminder rings at within the horizon: the `dueAt` when it is still to
 * come, the next occurrence otherwise (one ring, the missed ones are not made up), then the
 * series' own hour day after day.
 */
function occurrencesOf(reminder: Reminder, now: number): number[] {
  const dueAt = Date.parse(reminder.dueAt);
  if (reminder.repeat.kind === 'none') return dueAt > now ? [dueAt] : [];
  const anchorMinutes = anchorMinutesOf(reminder.seriesTime);
  const horizon = now + PLANNING_HORIZON_MS;
  const input = {
    dueAt,
    now,
    anchorMinutes,
    repeat: reminder.repeat,
    timeZone: reminder.timeZone,
  };
  const instants: number[] = [];
  let occurrence = dueAt > now ? dueAt : nextOccurrence(input);
  while (occurrence <= horizon) {
    instants.push(occurrence);
    occurrence = nextOccurrence({ ...input, dueAt: occurrence });
  }
  return instants;
}

/** The reminders' notifications: one per occurrence within the horizon. */
function desiredReminders(reminders: readonly Reminder[], now: number): DesiredNotification[] {
  return reminders.flatMap((reminder) =>
    occurrencesOf(reminder, now).map((occurrence) => {
      const dueAt = new Date(occurrence).toISOString();
      const content = reminderNotificationContent(reminder, occurrence);
      return {
        key: reminderKey(reminder.id, dueAt, content.title, content.body),
        date: occurrence,
        channelId: REMINDERS_CHANNEL,
        title: content.title,
        body: content.body,
        data: {
          murphy: 'reminder',
          reminderId: reminder.id,
          dueAt,
          title: content.title,
          body: content.body,
        },
      };
    }),
  );
}

/** The timers' notifications: one per running timer that has not ended yet. The alarm's mode
 * follows the exact alarms' permission: exact while it stands granted, best effort otherwise. */
function desiredTimers(
  timers: readonly Timer[],
  now: number,
  exact: boolean,
): DesiredNotification[] {
  return timers
    .filter((timer) => timer.status === 'running' && Date.parse(timer.endsAt) > now)
    .map((timer) => {
      const content = timerNotificationContent(timer);
      return {
        key: timerKey(timer.id, exact),
        date: Date.parse(timer.endsAt),
        channelId: TIMERS_CHANNEL,
        title: content.title,
        body: content.body,
        data: exact
          ? { murphy: 'timer', timerId: timer.id, v: '2', x: '1' }
          : { murphy: 'timer', timerId: timer.id, v: '2' },
      };
    });
}

/** Everything the phone should carry, from what the server holds and the instant of the read.
 * The timers' alarm mode comes in: exact while the exact alarms stand granted. */
export function desiredNotifications(
  reminders: readonly Reminder[],
  timers: readonly Timer[],
  now: number,
  exactTimers = false,
): DesiredNotification[] {
  const all = [...desiredReminders(reminders, now), ...desiredTimers(timers, now, exactTimers)];
  if (all.length <= SCHEDULED_LIMIT) return all;
  // Les plus proches d'abord : la fenêtre avance à chaque synchronisation.
  return all.sort((left, right) => left.date - right.date).slice(0, SCHEDULED_LIMIT);
}

/** What a synchronisation does: the notifications to add, and the keys of those to cancel. */
export interface Plan {
  add: DesiredNotification[];
  cancel: string[];
}

/**
 * Aligns the wished notifications on the ones already scheduled: a key already there is kept
 * untouched (a moved occurrence is a different key, so the old one is cancelled and the new one
 * added), a missing one is added, a stale one is cancelled.
 */
export function planNotifications(
  desired: readonly DesiredNotification[],
  scheduledKeys: readonly string[],
): Plan {
  const wanted = new Set(desired.map((one) => one.key));
  const scheduled = new Set(scheduledKeys);
  return {
    add: desired.filter((one) => !scheduled.has(one.key)),
    cancel: scheduledKeys.filter((key) => !wanted.has(key)),
  };
}
