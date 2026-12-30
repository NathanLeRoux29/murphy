import {
  alwaysInStock,
  goesToPantry,
  guessPlace,
  parseIngredientLine,
  SHOPPING_LIST_NAME,
  type ListItem,
  type PantryCheckEffect,
} from '@murphy/shared';
import type { Db } from '../db/client.js';
import { ListError, LIST_ITEM_NOT_FOUND, LIST_NOT_FOUND, listByName } from '../db/lists.js';
import { PantryError } from '../db/pantry.js';

/** Whether the list is « Courses », found by its name as the shopping finds it (`listByName`). */
function isShoppingList(db: Db, listId: string): boolean {
  const found = listByName(db.lists, SHOPPING_LIST_NAME);
  return 'list' in found && found.list.id === listId;
}

/**
 * What a checked item of « Courses » adds to the stock: its text read as an ingredient
 * (`parseIngredientLine`; an interval, « 2 à 3 tomates », without a quantity), at the place its
 * aisle tells (`guessPlace`), with the link an uncheck takes back. Nothing for an aisle that stays
 * out (`goesToPantry`), a staple, a full stock, nor a product without a quantity already there
 * without one: nothing was added to it.
 */
function addToPantry(db: Db, item: ListItem): PantryCheckEffect | null {
  if (!goesToPantry(item.aisle)) return null;
  const read = parseIngredientLine(item.text);
  if (alwaysInStock(read.name)) return null;
  const amount =
    read.detail === null
      ? { quantity: read.quantity, unit: read.unit }
      : { quantity: null, unit: null };
  const place = guessPlace(read.name, item.aisle);
  let added;
  try {
    added = db.pantry.add({ name: read.name, ...amount, place, expiresOn: null });
  } catch (error) {
    // A full stock, or a name the stock does not take: the item is checked all the same.
    if (error instanceof PantryError) return null;
    throw error;
  }
  if (added.merged && amount.quantity === null) return null;
  db.pantry.link(item.id, added.item.id, amount);
  return { action: 'added', name: added.item.name, place: added.item.place, ...amount };
}

/**
 * Checks or unchecks an item of a list, and, for the list « Courses », what it does to the stock
 * (#617), in the same transaction: a check adds the product bought (`addToPantry`), an uncheck
 * takes back what the check added (`unlink`), even from a product moved since or a list renamed.
 * The one way of a check, the route's and the tool `lists`'s. `pantry` is `null` when the stock
 * did not change — any other list, a check that changes nothing. A list or an item not there is
 * refused (`ListError`), nothing written.
 */
export function setListItemChecked(
  db: Db,
  listId: string,
  itemId: string,
  checked: boolean,
): { item: ListItem; pantry: PantryCheckEffect | null } {
  return db.transaction(() => {
    const read = db.lists.get(listId);
    if (read === undefined) throw new ListError('list_not_found', LIST_NOT_FOUND);
    const before = read.items.find(({ id }) => id === itemId);
    if (before === undefined) throw new ListError('item_not_found', LIST_ITEM_NOT_FOUND);
    const item = db.lists.setItemChecked(listId, itemId, checked);
    if (before.checked === checked) return { item, pantry: null };
    // An uncheck takes back what a link says, whatever the list is called now.
    if (!checked) return { item, pantry: db.pantry.unlink(itemId) };
    return { item, pantry: isShoppingList(db, listId) ? addToPantry(db, item) : null };
  });
}
