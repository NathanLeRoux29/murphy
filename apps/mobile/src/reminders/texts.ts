import type { Reminder, Timer } from '@murphy/shared';

/**
 * The texts of the notifications of the reminders and of the timers, taken from the validated
 * mock-up (section 5 of `docs/superpowers/specs/maquettes/2026-12-07-listes-rappels.html`). Pure:
 * the instants come in, the French texts go out; the hour of an occurrence is read in the time
 * zone of the reminder, never in the phone's own.
 */

/**
 * The hour of an instant, read in `timeZone`, as the notifications spell it: `18:30`. The time
 * zone comes in explicitly — a test or a reminder's one — never the machine's.
 */
export function clockTime(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(instant);
}

/** The content of a reminder's notification: its text, and the hour of this occurrence. */
export function reminderNotificationContent(reminder: Reminder, occurrence: number) {
  return { title: reminder.text, body: `Rappel de ${clockTime(occurrence, reminder.timeZone)}` };
}

/**
 * The content of a timer's notification: the label Murphy was given, then « c'est l'heure ! ».
 * The mock-up says « Minuteur de 12 min terminé » ; the server does not send a duration, so the
 * body stays without one.
 */
export function timerNotificationContent(timer: Timer) {
  return {
    title: timer.label === null ? "C'est l'heure !" : `${timer.label} : c'est l'heure !`,
    body: 'Minuteur terminé',
  };
}
