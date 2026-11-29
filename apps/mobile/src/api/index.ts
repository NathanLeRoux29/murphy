import { useSettingsStore } from '../settings/store';
import { createApiClient, type Settings } from './client';
import { fetch } from './fetch';
import type { StreamDeps } from './stream';
import { systemSleep, systemTimers } from './timers';

/**
 * The saved settings, read at each request so that a change in Réglages applies at once.
 * Throws when none are saved: both clients turn that into an `offline` failure.
 */
export function currentSettings(): Settings {
  const { settings } = useSettingsStore.getState();
  if (settings == null) throw new Error('Réglages absents.');
  return settings;
}

/** The app's API client: the only one the screens use. */
export const api = createApiClient({ getSettings: currentSettings, fetch });

/** What the app's reply streams need (`sendMessage`, `retryLastReply`). */
export const streamDeps: StreamDeps = {
  getSettings: currentSettings,
  fetch,
  sleep: systemSleep,
  timers: systemTimers,
};
