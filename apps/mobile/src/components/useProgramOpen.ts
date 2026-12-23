import * as SecureStore from 'expo-secure-store';
import { useCallback, useState } from 'react';

/**
 * Whether the card of the program shows its phases (#472): kept on the phone from one visit to the
 * next, as the cache of the greetings is (`greetings/cache.ts`), under its own key. Folded by
 * default, and when the value cannot be read.
 */
export const PROGRAM_OPEN_KEY = 'murphy.trainingProgramOpen';

/** Same storage options as the settings (`settings/storage.ts`): this phone only. */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** The state kept, read synchronously so that the card draws at once as it was left. */
function readOpen(): boolean {
  try {
    return SecureStore.getItem(PROGRAM_OPEN_KEY, OPTIONS) === '1';
  } catch {
    return false;
  }
}

/** The card unfolded or not, and how to change it: the change is kept for the next visit. */
export function useProgramOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(readOpen);
  const change = useCallback((next: boolean) => {
    setOpen(next);
    // A write that fails only forgets the state: the card stays as the owner left it.
    SecureStore.setItemAsync(PROGRAM_OPEN_KEY, next ? '1' : '0', OPTIONS).catch(() => undefined);
  }, []);
  return [open, change];
}
