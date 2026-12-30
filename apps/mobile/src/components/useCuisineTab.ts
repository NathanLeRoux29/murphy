import * as SecureStore from 'expo-secure-store';
import { useCallback, useState } from 'react';

/** The tabs of the Cuisine page: the notebook, the week of meals (#600), and the stock (#619). */
export type CuisineTab = 'notebook' | 'week' | 'pantry';

/**
 * The tab of the Cuisine page last opened, kept on the phone from one visit to the next, as the
 * card of the program is (`useProgramOpen`), under its own key. The notebook by default, and when
 * the value cannot be read.
 */
const CUISINE_TAB_KEY = 'murphy.cuisineTab';

/** Same storage options as the settings (`settings/storage.ts`): this phone only. */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** The tab kept, read synchronously so that the page draws at once as it was left. */
function readTab(): CuisineTab {
  try {
    const kept = SecureStore.getItem(CUISINE_TAB_KEY, OPTIONS);
    return kept === 'week' || kept === 'pantry' ? kept : 'notebook';
  } catch {
    return 'notebook';
  }
}

/** The tab open, and how to change it: the change is kept for the next visit. */
export function useCuisineTab(): [CuisineTab, (tab: CuisineTab) => void] {
  const [tab, setTab] = useState(readTab);
  const change = useCallback((next: CuisineTab) => {
    setTab(next);
    // A write that fails only forgets the tab: the page stays as the owner left it.
    SecureStore.setItemAsync(CUISINE_TAB_KEY, next, OPTIONS).catch(() => undefined);
  }, []);
  return [tab, change];
}
