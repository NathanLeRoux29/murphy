import { pantryItemSchema, type PantryItem } from '@murphy/shared';
import { File, Paths } from 'expo-file-system';
import { z } from 'zod';

import { createKeptCopy, type KeptCopyDeps, type KeptCopyStore } from '../offline/keptCopy';
import { useSettingsStore } from '../settings/store';

/**
 * The copy of the stock kept on the phone (#619), as the week of meals (#600) and the list
 * « Courses » (#601) are: replaced at each successful read of the tab Placard, read when the
 * server is out of reach (the shop gets a poor signal).
 */
export type PantryCopyStore = KeptCopyStore<PantryItem[]>;

/** The file of the app's copy, in its folder of documents (not the cache the system may clear). */
export function pantryCopyFile(): File {
  return new File(Paths.document, 'pantry.json');
}

/** The copy of the stock, in `file` (see `createKeptCopy`). */
export function createPantryCopy(deps: KeptCopyDeps): PantryCopyStore {
  return createKeptCopy({ version: 1, field: 'items', schema: z.array(pantryItemSchema) }, deps);
}

/** The app's copy of the stock, tied to the server of the Réglages. */
export const pantryCopy = createPantryCopy({
  file: pantryCopyFile,
  server: () => useSettingsStore.getState().settings?.serverUrl ?? null,
});
