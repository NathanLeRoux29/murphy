import type { Reminder, ReminderRepeat, Timer, TimerStatus } from '@murphy/shared';

import type { ReminderCardStatus } from '../state/reminderCards';

import { clockTime } from '../reminders/texts';

/*
 * The texts of the Rappels page and of its entry in the tools menu (#282), as the validated
 * mockup writes them (`docs/superpowers/specs/maquettes/2026-12-07-listes-rappels.html`, section
 * 4). The day and the hour of a reminder are read in its own time zone, like its notification.
 */

const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'] as const;
const WEEKDAYS_SHORT = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'] as const;
const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
] as const;
const MONTHS_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
] as const;

/** How far, in days, a date still goes with its day of the week: the week around today. */
const WEEK_DAYS = 6;
/** How far, in days, a date goes without its year: about six months either way. */
const YEAR_DAYS = 180;

/** The day an instant falls on in `timeZone`, `YYYY-MM-DD`. */
function dayIn(instant: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const part = (type: string): string => parts.find((one) => one.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The days from 1970 to a day `YYYY-MM-DD`, read part by part. */
function dayNumber(day: string): number {
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number);
  return Date.UTC(year, month - 1, date) / 86_400_000;
}

/** The day of the week of a day `YYYY-MM-DD`, as the reminders count them: `0` is Sunday. */
function weekdayOfDay(day: string): number {
  return new Date(dayNumber(day) * 86_400_000).getUTCDay();
}

/** The date of the month, with the French ordinal of the first: « 1ᵉʳ », « 14 ». */
function ordinal(date: number): string {
  return date === 1 ? '1ᵉʳ' : String(date);
}

/**
 * The day of a reminder, as the mockup writes it under its hour: « aujourd’hui », « demain »,
 * « hier », « lun. 14 déc. » within the week around today, « 1ᵉʳ janv. » further, and the year
 * past about six months.
 */
export function reminderDayLabel(instant: number, timeZone: string, now: number): string {
  const day = dayIn(instant, timeZone);
  const offset = dayNumber(day) - dayNumber(dayIn(now, timeZone));
  if (offset === 0) return 'aujourd’hui';
  if (offset === 1) return 'demain';
  if (offset === -1) return 'hier';
  const [year = '', month = 1, date = 1] = day.split('-').map(Number);
  const dated = `${ordinal(date)} ${MONTHS_SHORT[month - 1] ?? ''}`;
  if (Math.abs(offset) <= WEEK_DAYS) return `${WEEKDAYS_SHORT[weekdayOfDay(day)] ?? ''} ${dated}`;
  return Math.abs(offset) > YEAR_DAYS ? `${dated} ${String(year)}` : dated;
}

/** A day of the panel, said in full: « jeudi 10 décembre 2026 ». */
export function dayLongLabel(day: string): string {
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number);
  const weekday = WEEKDAYS[weekdayOfDay(day)] ?? '';
  return `${weekday} ${ordinal(date)} ${MONTHS[month - 1] ?? ''} ${String(year)}`;
}

/** What a monthly repetition on `date` means: « Le 10 de chaque mois. », the short months said. */
export function monthlyHint(date: number): string {
  const shorter = date > 28 ? ', ou le dernier jour des mois plus courts' : '';
  return `Le ${ordinal(date)} de chaque mois${shorter}.`;
}

/** The phone's own time zone: a new reminder rings at the hour the owner reads on it. */
export function phoneTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The hour of a reminder, read in its time zone: « 18:30 ». */
export function reminderTime(reminder: Pick<Reminder, 'dueAt' | 'timeZone'>): string {
  return clockTime(Date.parse(reminder.dueAt), reminder.timeZone);
}

/** The days of a week, Monday first, as the French week reads them. */
function mondayFirst(weekdays: readonly number[]): number[] {
  return [...new Set(weekdays)].sort((left, right) => ((left + 6) % 7) - ((right + 6) % 7));
}

/** « a, b et c ». */
function joined(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} et ${words.at(-1) ?? ''}`;
}

/** How a reminder repeats, as the mockup writes it; `null` for one that rings once. */
export function reminderRepeatLabel(repeat: ReminderRepeat): string | null {
  switch (repeat.kind) {
    case 'none':
      return null;
    case 'daily':
      return 'tous les jours';
    case 'weekly':
      if (new Set(repeat.weekdays).size === 7) return 'tous les jours';
      return `chaque ${joined(mondayFirst(repeat.weekdays).map((day) => WEEKDAYS[day] ?? ''))}`;
    case 'monthly':
      return `chaque mois, le ${ordinal(repeat.monthDay)}`;
  }
}

/** What remains of a timer, « 08:42 », with the hours when there are some: « 1:02:03 ». */
export function countdown(msLeft: number): string {
  const seconds = Math.max(0, Math.ceil(msLeft / 1000));
  const pad = (value: number): string => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const rest = `${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
  return hours > 0 ? `${String(hours)}:${rest}` : rest;
}

/** The active reminders whose hour falls today, in their own time zone, gone by or not. */
export function todayReminderCount(reminders: readonly Reminder[], now: number): number {
  return reminders.filter(
    (one) =>
      one.status === 'active' &&
      dayIn(Date.parse(one.dueAt), one.timeZone) === dayIn(now, one.timeZone),
  ).length;
}

/** The count of the entry « Rappels » of the tools menu: « 2 aujourd’hui », none for zero. */
export function remindersTodayLabel(count: number): string | null {
  return count === 0 ? null : `${String(count)} aujourd’hui`;
}

/**
 * The two lists of the page: the reminders to come, the next first; then the ones gone by — the
 * active ones whose hour passed, and the done ones — the most recent first. The cancelled ones
 * are neither: they are left out.
 */
export function reminderSections(
  active: readonly Reminder[],
  past: readonly Reminder[],
  now: number,
): { upcoming: Reminder[]; past: Reminder[] } {
  const at = (one: Reminder): number => Date.parse(one.dueAt);
  return {
    upcoming: active.filter((one) => at(one) >= now).sort((left, right) => at(left) - at(right)),
    past: [
      ...active.filter((one) => at(one) < now),
      ...past.filter((one) => one.status === 'done'),
    ].sort((left, right) => at(right) - at(left)),
  };
}

/** The timers still running, the next to ring first. */
export function runningTimers(timers: readonly Timer[], now: number): Timer[] {
  return timers
    .filter((one) => one.status === 'running' && Date.parse(one.endsAt) > now)
    .sort((left, right) => Date.parse(left.endsAt) - Date.parse(right.endsAt));
}

/** What the panel of a reminder edits: its text, day, hour and repetition. */
export interface ReminderForm {
  text: string;
  /** `YYYY-MM-DD`, in the reminder's time zone. */
  day: string;
  /** `HH:mm`, in the reminder's time zone. */
  time: string;
  kind: ReminderRepeat['kind'];
  /** The days of a weekly repetition; the day of `day` until one is chosen. */
  weekdays: number[];
  /**
   * The day of the month of a monthly repetition: the series' own (a 31st stays the 31st on its
   * February occurrence), the date of `day` otherwise; a new date chosen sets it again.
   */
  monthDay: number;
}

/** A new reminder: no text yet, the next full hour, today — tomorrow past midnight. */
export function newReminderForm(now: number, timeZone: string): ReminderForm {
  const minute = now - (now % 60_000);
  const minutes = Number(clockTime(minute, timeZone).slice(3, 5));
  const instant = minute + (60 - minutes) * 60_000;
  const day = dayIn(instant, timeZone);
  return {
    text: '',
    day,
    time: clockTime(instant, timeZone),
    kind: 'none',
    weekdays: [weekdayOfDay(day)],
    monthDay: Number(day.slice(8, 10)),
  };
}

/** The panel of an existing reminder, read in its time zone. */
export function reminderFormOf(reminder: Reminder): ReminderForm {
  const day = dayIn(Date.parse(reminder.dueAt), reminder.timeZone);
  return {
    text: reminder.text,
    day,
    time: reminderTime(reminder),
    kind: reminder.repeat.kind,
    weekdays: reminder.repeat.kind === 'weekly' ? reminder.repeat.weekdays : [weekdayOfDay(day)],
    monthDay:
      reminder.repeat.kind === 'monthly' ? reminder.repeat.monthDay : Number(day.slice(8, 10)),
  };
}

/** The repetition the form says; `null` for a week without any day. */
export function repeatOfForm(form: ReminderForm): ReminderRepeat | null {
  switch (form.kind) {
    case 'none':
      return { kind: 'none' };
    case 'daily':
      return { kind: 'daily' };
    case 'weekly':
      return form.weekdays.length === 0
        ? null
        : { kind: 'weekly', weekdays: [...new Set(form.weekdays)].sort((a, b) => a - b) };
    case 'monthly':
      return { kind: 'monthly', monthDay: form.monthDay };
  }
}

/*
 * The cards of the reminders and the timers in the conversation (#283), as the validated mockup
 * writes them (section 6): « Lun. 14 déc. à 08:00 · chaque lundi », « Pâtes · 12:00 ».
 */

/** A timer stopped while the server was out of reach: on the Rappels page as on a card. */
export const QUEUED_TIMER_STOP =
  'Minuteur arrêté sur le téléphone. Le serveur le saura dès qu’il sera joignable.';

/** The day and the hour of a reminder's next ring on its card: « Lun. 14 déc. à 08:00 ». */
export function reminderCardWhen(
  reminder: Pick<Reminder, 'dueAt' | 'timeZone'>,
  now: number,
): string {
  const day = reminderDayLabel(Date.parse(reminder.dueAt), reminder.timeZone, now);
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} à ${reminderTime(reminder)}`;
}

/** The wall clock of `timeZone` at `instant`, to the second, as the milliseconds of a UTC date. */
function wallClock(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const part = (type: string): number => Number(parts.find((one) => one.type === type)?.value);
  // Certains moteurs écrivent minuit « 24 » malgré `h23` : ce serait un délai nul, en boucle.
  return Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour') % 24,
    part('minute'),
    part('second'),
  );
}

/**
 * How long until the next midnight in `timeZone`: what a card says of a day (« demain ») holds
 * until then. Read on the wall clock, so a change of hour earlier in the day counts right; one
 * before the midnight (a night of March or October) is taken off or added (#371). A midnight the
 * zone skips (its hour changing at midnight) leaves the day changing at the end of that hour.
 */
export function msUntilNextDay(now: number, timeZone: string): number {
  const offset = (instant: number): number =>
    wallClock(instant, timeZone) - (instant - (instant % 1000));
  const day = (instant: number): number => Math.floor(wallClock(instant, timeZone) / 86_400_000);
  const onTheWall = 86_400_000 - (wallClock(now, timeZone) % 86_400_000) - (now % 1000);
  const real = onTheWall - (offset(now + onTheWall) - offset(now));
  const nextDay = real > 0 && day(now + real) > day(now);
  return nextDay ? real : onTheWall;
}

/** What a card says of a reminder no longer active; nothing while it is. */
export function reminderCardStatusLabel(status: ReminderCardStatus): string | null {
  switch (status) {
    case 'active':
      return null;
    case 'done':
      return 'Fait';
    case 'cancelled':
      return 'Annulé';
    case 'gone':
      return 'Ce rappel n’existe plus';
  }
}

/** The line of a timer's card: its name, then what remains, or that it is over or stopped. */
export function timerCardValue(label: string | null, status: TimerStatus, msLeft: number): string {
  const state = status === 'running' ? countdown(msLeft) : status === 'done' ? 'terminé' : 'arrêté';
  if (label !== null) return `${label} · ${state}`;
  return `${state.charAt(0).toUpperCase()}${state.slice(1)}`;
}
