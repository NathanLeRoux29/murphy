import { fileURLToPath } from 'node:url';
import { MAX_PANTRY_ITEMS, type Aisle } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../db/client.js';
import { ListError } from '../db/lists.js';
import { setListItemChecked } from './shoppingCheck.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe('setListItemChecked', () => {
  let db: Db;

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder, now: () => Date.UTC(2026, 11, 30, 12) });
  });
  afterEach(() => {
    db.close();
  });

  /** An item of the list `listName` (created when needed), with its aisle. */
  function itemOn(listName: string, text: string, aisle: Aisle | null) {
    const existing = db.lists.list().find(({ name }) => name === listName);
    const list = existing ?? db.lists.create(listName);
    const [item] = db.lists.addItems(list.id, [{ text, aisle }]);
    if (item === undefined) throw new Error('No item.');
    return { listId: list.id, itemId: item.id };
  }

  it('checks an item of « Courses » into the pantry, at the place its aisle tells', () => {
    const { listId, itemId } = itemOn('Courses', '4 œufs', 'dairy');
    const checked = setListItemChecked(db, listId, itemId, true);
    expect(checked.item).toMatchObject({ id: itemId, checked: true });
    expect(checked.pantry).toEqual({
      action: 'added',
      name: 'œufs',
      place: 'fridge',
      quantity: 4,
      unit: null,
    });
    expect(db.pantry.list()).toMatchObject([{ name: 'œufs', quantity: 4, place: 'fridge' }]);
  });

  it('adds to a product already there, and the uncheck takes back what it added', () => {
    db.pantry.add({ name: 'Œufs', quantity: 2, unit: null, place: 'fridge', expiresOn: null });
    const { listId, itemId } = itemOn('Courses', '4 œufs', 'dairy');
    setListItemChecked(db, listId, itemId, true);
    expect(db.pantry.list()).toMatchObject([{ name: 'Œufs', quantity: 6 }]);
    // Moved meanwhile: the uncheck still takes from it.
    const [eggs] = db.pantry.list();
    db.pantry.update(eggs?.id ?? '', { place: 'pantry' });
    const unchecked = setListItemChecked(db, listId, itemId, false);
    expect(unchecked.item.checked).toBe(false);
    expect(unchecked.pantry).toEqual({
      action: 'removed',
      name: 'Œufs',
      place: 'pantry',
      quantity: 4,
      unit: null,
    });
    expect(db.pantry.list()).toMatchObject([{ quantity: 2 }]);
  });

  it('reads the quantity and the unit of the item, a product without them too', () => {
    const flour = itemOn('Courses', '500 g semoule', 'grocery');
    const rice = itemOn('Courses', 'riz', 'grocery');
    const peas = itemOn('Courses', '1 kg petits pois surgelés', 'frozen');
    expect(setListItemChecked(db, flour.listId, flour.itemId, true).pantry).toMatchObject({
      name: 'semoule',
      quantity: 500,
      unit: 'g',
      place: 'pantry',
    });
    expect(setListItemChecked(db, rice.listId, rice.itemId, true).pantry).toMatchObject({
      name: 'riz',
      quantity: null,
      unit: null,
    });
    expect(setListItemChecked(db, peas.listId, peas.itemId, true).pantry).toMatchObject({
      place: 'freezer',
    });
    // Unchecked, the product added without a quantity goes.
    expect(setListItemChecked(db, rice.listId, rice.itemId, false).pantry).toMatchObject({
      action: 'removed',
      name: 'riz',
    });
    expect(db.pantry.list().map(({ name }) => name)).toEqual(['petits pois surgelés', 'semoule']);
  });

  it('adds an interval without a quantity', () => {
    const { listId, itemId } = itemOn('Courses', '2 à 3 tomates', 'produce');
    expect(setListItemChecked(db, listId, itemId, true).pantry).toEqual({
      action: 'added',
      name: 'tomates',
      place: 'fridge',
      quantity: null,
      unit: null,
    });
    expect(db.pantry.list()).toMatchObject([{ name: 'tomates', quantity: null, unit: null }]);
  });

  it('takes back what the check added after the list was renamed', () => {
    const { listId, itemId } = itemOn('Courses', '4 œufs', 'dairy');
    setListItemChecked(db, listId, itemId, true);
    db.lists.rename(listId, 'Marché');
    expect(setListItemChecked(db, listId, itemId, false).pantry).toEqual({
      action: 'removed',
      name: 'œufs',
      place: 'fridge',
      quantity: 4,
      unit: null,
    });
    expect(db.pantry.list()).toEqual([]);
  });

  it('adds nothing for the bathroom, the house, an item without an aisle, a staple', () => {
    for (const [text, aisle] of [
      ['Dentifrice', 'hygiene'],
      ['Éponges', 'home'],
      ['Piles', null],
      ['1 l huile d’olive', 'grocery'],
    ] as const) {
      const { listId, itemId } = itemOn('Courses', text, aisle);
      const checked = setListItemChecked(db, listId, itemId, true);
      expect(checked.item.checked).toBe(true);
      expect(checked.pantry).toBeNull();
      expect(setListItemChecked(db, listId, itemId, false).pantry).toBeNull();
    }
    expect(db.pantry.list()).toEqual([]);
  });

  it('leaves the pantry alone for another list', () => {
    const { listId, itemId } = itemOn('Apéro', '4 œufs', 'dairy');
    expect(setListItemChecked(db, listId, itemId, true).pantry).toBeNull();
    expect(db.pantry.list()).toEqual([]);
  });

  it('finds « Courses » whatever its case, and does nothing for a check that changes nothing', () => {
    const { listId, itemId } = itemOn('courses', '2 courgettes', 'produce');
    expect(setListItemChecked(db, listId, itemId, true).pantry).toMatchObject({ quantity: 2 });
    expect(setListItemChecked(db, listId, itemId, true).pantry).toBeNull();
    expect(db.pantry.list()).toMatchObject([{ quantity: 2 }]);
  });

  it('checks anyway, adding nothing, when the pantry is full', () => {
    for (let index = 0; index < MAX_PANTRY_ITEMS; index++) {
      db.pantry.add({
        name: `produit ${String(index)}`,
        quantity: null,
        unit: null,
        place: 'pantry',
        expiresOn: null,
      });
    }
    const { listId, itemId } = itemOn('Courses', '2 courgettes', 'produce');
    const checked = setListItemChecked(db, listId, itemId, true);
    expect(checked.item.checked).toBe(true);
    expect(checked.pantry).toBeNull();
  });

  it('adds no link when the product was already there without a quantity', () => {
    db.pantry.add({ name: 'riz', quantity: null, unit: null, place: 'pantry', expiresOn: null });
    const { listId, itemId } = itemOn('Courses', 'riz', 'grocery');
    expect(setListItemChecked(db, listId, itemId, true).pantry).toBeNull();
    expect(setListItemChecked(db, listId, itemId, false).pantry).toBeNull();
    expect(db.pantry.list()).toHaveLength(1);
  });

  it('refuses a list or an item not there, nothing written', () => {
    const { listId } = itemOn('Courses', '2 courgettes', 'produce');
    expect(() =>
      setListItemChecked(db, listId, '00000000-0000-4000-8000-0000000000ff', true),
    ).toThrow(ListError);
    expect(db.pantry.list()).toEqual([]);
  });
});
