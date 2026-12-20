import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { useSettingsStore } from '../settings/store';
import { MAIL_TASK } from './alerts';
import { checkAppMailAlerts } from './app';

/**
 * The background task of the important mails (#443): WorkManager runs it about every 15 minutes,
 * with the app alive or dead, and the bundle runs from the top — the entry point (`index.ts`)
 * loads this module before the router, so `TaskManager.defineTask` below runs even when no screen
 * is rendered. The dead app has loaded nothing else: the settings (the server's address and the
 * access code) are read here, before the check.
 */
async function handleMailTask(): Promise<number> {
  useSettingsStore.getState().load();
  const result = await checkAppMailAlerts();
  return result === 'failed'
    ? BackgroundTask.BackgroundTaskResult.Failed
    : BackgroundTask.BackgroundTaskResult.Success;
}

TaskManager.defineTask(MAIL_TASK, () => handleMailTask());
