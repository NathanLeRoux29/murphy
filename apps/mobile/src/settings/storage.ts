import * as SecureStore from 'expo-secure-store';

import type { Settings } from '../api/client';
import { validateAccessToken, validateServerUrl } from './validation';

export const SERVER_URL_KEY = 'murphy.serverUrl';
export const ACCESS_TOKEN_KEY = 'murphy.accessToken';

/**
 * iOS: the keychain items are readable once the phone has been unlocked, and never leave it
 * (neither iCloud Keychain nor a backup restored on another device). Ignored on Android, where
 * the config plugin keeps the values out of the backups.
 */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** The stored value, or `null` when it is missing, not a string or unreadable. */
function read(key: string): string | null {
  // Typed as `unknown`: anything but a string (`null` when missing) counts as missing.
  let value: unknown;
  try {
    value = SecureStore.getItem(key, OPTIONS);
  } catch {
    // The original error is dropped: nothing about the stored values leaks.
    return null;
  }
  return typeof value === 'string' ? value : null;
}

/**
 * The saved settings, or `null` when they are missing, invalid or unreadable. The read is
 * synchronous (two short values) so that the first screen is chosen without a loading state.
 */
export function loadSettings(): Settings | null {
  const serverUrl = read(SERVER_URL_KEY);
  const accessToken = read(ACCESS_TOKEN_KEY);
  if (serverUrl === null || accessToken === null) return null;
  const url = validateServerUrl(serverUrl);
  const token = validateAccessToken(accessToken);
  if (!url.ok || !token.ok) return null;
  return { serverUrl: url.value, accessToken: token.value };
}

/**
 * Writes already validated settings to the encrypted storage. The two writes are not atomic: if
 * the code cannot be written, the previous address is put back (or removed if there was none),
 * as far as possible, so that a new address is never paired with the previous code. The original
 * failure is then passed on.
 */
export async function saveSettings(settings: Settings): Promise<void> {
  const previousUrl = read(SERVER_URL_KEY);
  await SecureStore.setItemAsync(SERVER_URL_KEY, settings.serverUrl, OPTIONS);
  try {
    await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, settings.accessToken, OPTIONS);
  } catch (error) {
    try {
      await (previousUrl === null
        ? SecureStore.deleteItemAsync(SERVER_URL_KEY, OPTIONS)
        : SecureStore.setItemAsync(SERVER_URL_KEY, previousUrl, OPTIONS));
    } catch {
      // Best effort: the failure that matters is the original one.
    }
    throw error;
  }
}
