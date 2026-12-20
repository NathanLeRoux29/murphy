import type { GmailSettings } from '@murphy/shared';
import * as BackgroundTask from 'expo-background-task';
import * as ExpoNotifications from 'expo-notifications';

import { googleApi, mailAlertsApi } from '../api';
import type { NotificationsModule } from '../reminders/notifier';
import { askNotificationsPermission, secureStorage } from '../reminders/app';
import { createMailCheck, ensureMailChannel, MAIL_TASK, type MailCheckResult } from './alerts';
import { newClaimId } from './claimId';

/**
 * The app's own wiring of the important mails (#443): the real module of `expo-notifications`,
 * the real client, the phone's storage, and the background task of `expo-background-task`. The
 * task (`mail/task.ts`), the layout (start-up, return to the foreground) and the screen
 * Réglages › Google only call `checkAppMailAlerts` and `syncMailAlerts`.
 */

/** Where the claim in flight and the batches shown are kept: this phone only. */
const STORAGE_KEY = 'murphy.mail.alerts';

/**
 * The least time between two runs of the background task, in minutes: Android's own minimum.
 * WorkManager runs it later, with network and enough battery only.
 */
const TASK_INTERVAL_MINUTES = 15;

const notifications = ExpoNotifications as unknown as NotificationsModule;

/** The one check at a time of the app, shared by the background task and the foreground. */
const check = createMailCheck({
  now: () => new Date(),
  newClaimId,
  claim: (request) => mailAlertsApi.claim(request),
  storage: secureStorage(STORAGE_KEY),
  notifications,
});

/** One check of the important mails. Never throws: a failure is answered at the next one. */
export async function checkAppMailAlerts(): Promise<MailCheckResult> {
  try {
    return await check();
  } catch {
    return 'failed';
  }
}

/**
 * Aligns the background task on the switch « Notifications des mails importants »: at the
 * start-up and the return to the foreground (the switch read from the server), and after a change
 * on the screen Réglages › Google (the settings the server gave back). Switched on, the
 * notification permission is asked when missing, the task is registered (nothing done when it
 * already is), and a check runs at once: a notification does not wait for the task. Switched off,
 * the task is removed. Never throws: out of reach, the phone keeps what it has.
 */
export async function syncMailAlerts(settings?: GmailSettings): Promise<void> {
  try {
    const alerts = settings?.alerts ?? (await googleApi.status()).mailAlerts;
    if (!alerts) {
      await BackgroundTask.unregisterTaskAsync(MAIL_TASK);
      return;
    }
    // Le canal existe dès l'allumage : il se règle à part dans Android avant la première alerte.
    await ensureMailChannel({ notifications });
    // Non attendue, comme pour le briefing : la question attend le propriétaire.
    void askNotificationsPermission();
    await BackgroundTask.registerTaskAsync(MAIL_TASK, { minimumInterval: TASK_INTERVAL_MINUTES });
    await checkAppMailAlerts();
  } catch {
    // Jamais au propriétaire : le prochain retour au premier plan refera l'essai.
  }
}
