import * as ExpoNotifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';

import { useSettingsStore } from '../settings/store';
import { respondDeps } from './app';
import { RESPONSE_TASK, responseOfTask, respondToResponse } from './respond';

/**
 * The task of the buttons on the notifications while the app is dead: Android triggers it
 * headless, and the bundle runs from the top — the entry point (`index.ts`) loads this module
 * before the router, so `TaskManager.defineTask` below runs even when no screen is rendered.
 *
 * The dead app has loaded nothing else: the settings are read here, before the action — without
 * them the client of the routes sees none, takes the action for an offline one and leaves it
 * queued for nothing. The touch on the *body* of a notification opens the app instead, and is
 * answered there (`startReminders`, `handleInitialResponse`).
 */
async function handleResponseTask(payload: unknown): Promise<number> {
  useSettingsStore.getState().load();
  const response = responseOfTask((payload as { data?: unknown } | null)?.data);
  if (response === undefined) return ExpoNotifications.BackgroundNotificationTaskResult.NoData;
  await respondToResponse(response, respondDeps()).catch(() => {
    // Comme partout : une touche dont l'action a échoué reste en file, rien à dire ici.
  });
  return ExpoNotifications.BackgroundNotificationTaskResult.NewData;
}

TaskManager.defineTask(RESPONSE_TASK, (body) => handleResponseTask(body));
