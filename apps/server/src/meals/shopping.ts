import {
  mergeShoppingItem,
  SHOPPING_LIST_NAME,
  shoppingItemText,
  type Aisle,
  type MealShoppingAddResponse,
  type ShoppingItemRequest,
} from '@murphy/shared';
import type { Db } from '../db/client.js';
import { listByName } from '../db/lists.js';

/** An item of the list « Courses » as the additions change it. */
interface Pending {
  text: string;
  aisle: Aisle | null;
}

/**
 * Adds the ingredients the owner kept checked to the list « Courses » (#598), in one transaction:
 * the list is found by its name as the tool `lists` finds it (`listByName`), without case,
 * accents nor article,
 * and created when there is none — the gesture of the owner asks for it. Each ingredient joins an
 * item still to do it goes with (`mergeShoppingItem`: « 200 g farine » and 300 g make « 500 g
 * farine »), the checked ones being bought already; otherwise it is a new item, with its aisle.
 * The ceiling of a list stays: beyond it, nothing is written. `updated` counts the items already
 * there that changed.
 */
export function addShoppingItems(
  db: Db,
  items: readonly ShoppingItemRequest[],
): MealShoppingAddResponse {
  return db.transaction(() => {
    const found = listByName(db.lists, SHOPPING_LIST_NAME);
    const list = 'list' in found ? found.list : db.lists.create(SHOPPING_LIST_NAME);
    const toDo = (db.lists.get(list.id)?.items ?? []).filter((item) => !item.checked);
    const kept = toDo.map((item) => ({ id: item.id, text: item.text, aisle: item.aisle }));
    const fresh: Pending[] = [];
    for (const need of items) {
      const target = [...kept, ...fresh].find(
        (item) => mergeShoppingItem(item.text, need) !== null,
      );
      if (target === undefined) {
        fresh.push({ text: shoppingItemText(need), aisle: need.aisle });
        continue;
      }
      target.text = mergeShoppingItem(target.text, need) ?? target.text;
      target.aisle ??= need.aisle;
    }
    let updated = 0;
    for (const item of kept) {
      const before = toDo.find(({ id }) => id === item.id);
      if (before === undefined || (before.text === item.text && before.aisle === item.aisle)) {
        continue;
      }
      if (before.text !== item.text) db.lists.setItemText(list.id, item.id, item.text);
      if (before.aisle !== item.aisle) db.lists.setItemAisle(list.id, item.id, item.aisle);
      updated++;
    }
    const known = new Set(toDo.map(({ id }) => id));
    const added =
      fresh.length === 0
        ? 0
        : db.lists.addItems(list.id, fresh).filter(({ id }) => !known.has(id)).length;
    return { listId: list.id, added, updated };
  });
}
