import { listDetailResponseSchema, type ListDetailResponse } from '@murphy/shared';
import { File, Paths } from 'expo-file-system';

import { createKeptCopy, type KeptCopyDeps, type KeptCopyStore } from '../offline/keptCopy';
import { useSettingsStore } from '../settings/store';

/**
 * The copy of the list « Courses » kept on the phone (#601), as the week of meals is (#600): the
 * list and its items as its screen last showed them, read when the server is out of reach in the
 * shop. Only that list is kept (`isShoppingList`).
 */
export type ShoppingListCopyStore = KeptCopyStore<ListDetailResponse>;

/** The file of the app's copy, in its folder of documents (not the cache the system may clear). */
export function shoppingListCopyFile(): File {
  return new File(Paths.document, 'shopping-list.json');
}

/** The copy of the list, in `file` (see `createKeptCopy`). */
export function createShoppingListCopy(deps: KeptCopyDeps): ShoppingListCopyStore {
  return createKeptCopy({ version: 1, field: 'list', schema: listDetailResponseSchema }, deps);
}

/** The app's copy of the list « Courses », tied to the server of the Réglages. */
export const shoppingListCopy = createShoppingListCopy({
  file: shoppingListCopyFile,
  server: () => useSettingsStore.getState().settings?.serverUrl ?? null,
});
