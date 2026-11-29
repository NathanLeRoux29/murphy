import * as SecureStore from 'expo-secure-store';

import type { Settings } from '../api/client';
import { validateAccessToken, validateServerUrl } from './validation';

export const SERVER_URL_KEY = 'murphy.serverUrl';
export const ACCESS_TOKEN_KEY = 'murphy.accessToken';

/**
 * The saved settings, or `null` when they are missing, invalid or unreadable. The read is
 * synchronous (two short values) so that the first screen is chosen without a loading state.
 */
export function loadSettings(): Settings | null {
  // Typed as `unknown`: anything but a string (`null` when missing) counts as missing.
  let serverUrl: unknown;
  let accessToken: unknown;
  try {
    serverUrl = SecureStore.getItem(SERVER_URL_KEY);
    accessToken = SecureStore.getItem(ACCESS_TOKEN_KEY);
  } catch {
    // The original error is dropped: nothing about the stored values leaks.
    return null;
  }
  if (typeof serverUrl !== 'string' || typeof accessToken !== 'string') return null;
  const url = validateServerUrl(serverUrl);
  const token = validateAccessToken(accessToken);
  if (!url.ok || !token.ok) return null;
  return { serverUrl: url.value, accessToken: token.value };
}

/** Writes already validated settings to the encrypted storage. */
export async function saveSettings(settings: Settings): Promise<void> {
  await SecureStore.setItemAsync(SERVER_URL_KEY, settings.serverUrl);
  await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, settings.accessToken);
}
