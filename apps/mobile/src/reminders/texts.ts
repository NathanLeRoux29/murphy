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
 * The content of a timer's notification: the label Murphy was given, then « c'est l'heure ! ». The
 * mock-up says « Minuteur de 12 min terminé » ; the server does not send a duration, so the
 * body stays without one.
 */
export function timerNotificationContent(timer: Timer) {
  return {
    title: timer.label === null ? "C'est l'heure !" : `${timer.label} : c'est l'heure !`,
    body: 'Minuteur terminé',
  };
}

/**
 * The content of a report's stand-in: the reminder's own title (the one the touched notification
 * carried), and the hour the stand-in rings at, read in the phone's zone — the stand-in is
 * local, the synchronisation will replace it with the occurrence the server holds, read in the
 * reminder's zone. The report may have been taken by the server (the stand-in only covers a
 * synchronisation cut by a dead app) or pressed while the server was out of reach: the text
 * says neither.
 */
export function snoozeStandInContent(
  title: string | undefined,
  ringsAt: number,
): { title: string; body: string } {
  return {
    title: title ?? 'Rappel',
    body: `Reporté : nouvelle sonnerie vers ${new Intl.DateTimeFormat('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(ringsAt)}.`,
  };
}

/** The app's own word, shown before the system's dialog: short, in French, and honest. */
export const permissionExplanation =
  'Murphy a besoin des notifications pour faire sonner tes rappels et tes minuteurs.';

/** The page's note when the exact alarms were refused: the rings keep their hour on most phones. */
export const exactAlarmRefusedNote =
  'Sans alarme exacte, les rappels peuvent sonner avec un peu de retard.';

/**
 * The page's line and button when the notifications stand granted but nothing has yet asked for
 * the exact alarms (Android 14 refuses them by default): the timers may ring late without them.
 * Hors maquette : textes à valider par le propriétaire.
 */
export const exactAlarmAskNote =
  'Les minuteurs peuvent sonner en retard sans l’autorisation des alarmes exactes.';
export const exactAlarmAskButton = 'Autoriser les alarmes exactes';
