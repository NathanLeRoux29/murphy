import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { useSettingsStore } from '../settings/store';
import { checkAppUpdate } from './app';
import { APP_UPDATE_TASK } from './check';

/**
 * The background task of the updates (#509): WorkManager runs it about every 15 minutes, with the
 * app alive or dead, like the one of the important mails (`mail/task.ts`). The entry point loads
 * this module before the router; the dead app has loaded nothing else, so the settings (the
 * server's address and the access code) are read here, before the check.
 */
export async function handleAppUpdateTask(): Promise<number> {
  useSettingsStore.getState().load();
  const result = await checkAppUpdate();
  return result === 'failed' || result === 'offline'
    ? BackgroundTask.BackgroundTaskResult.Failed
    : BackgroundTask.BackgroundTaskResult.Success;
}

TaskManager.defineTask(APP_UPDATE_TASK, () => handleAppUpdateTask());
