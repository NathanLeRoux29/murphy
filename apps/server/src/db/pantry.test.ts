import { fileURLToPath } from 'node:url';
import { MAX_PANTRY_ITEMS, pantryItemSchema, type PantryItem } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import { PantryError, type NewPantryItem, type PantryRefusal } from './pantry';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

/** The pantry error `fn` throws; any other error is thrown again. */
function refusal(fn: () => unknown): PantryRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof PantryError) return error.reason;
    throw error;
  }
  throw new Error('Not refused.');
}

function product(overrides: Partial<NewPantryItem> = {}): NewPantryItem {
  return {
    name: 'courgettes',
    quantity: 2,
    unit: null,
    place: 'fridge',
    expiresOn: null,
    ...overrides,
  };
}

describe('PantryStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', {
      migrationsFolder,
      now: () => (clock += 10),
      newId: makeIds(),
    });
  });
  afterEach(() => {
    db.close();
  });

  /** The product of `id`, which the test knows is there. */
  function itemOf(id: string): PantryItem {
    const found = db.pantry.get(id);
    if (found === undefined) throw new Error(`No product ${id}.`);
    return found;
  }

  describe('add', () => {
    it('adds a product, valid by the shared schema, its unit written as the recipes write it', () => {
      const { item, merged } = db.pantry.add(
        product({ name: ' semoule ', quantity: 500, unit: 'grammes', place: 'pantry' }),
      );
      expect(merged).toBe(false);
      expect(pantryItemSchema.parse(item)).toEqual(item);
      expect(item).toMatchObject({
        name: 'semoule',
        quantity: 500,
        unit: 'g',
        place: 'pantry',
        expiresOn: null,
      });
      expect(db.pantry.list()).toEqual([item]);
    });

    it('adds up a product of the same name, place and a unit that goes with it, the nearest date kept', () => {
      const first = db.pantry.add(
        product({ name: 'crème fraîche', quantity: 20, unit: 'cl', expiresOn: '2027-01-05' }),
      ).item;
      const second = db.pantry.add(
        product({ name: 'Crèmes fraîches', quantity: 1, unit: 'l', expiresOn: '2027-01-02' }),
      );
      expect(second.merged).toBe(true);
      expect(second.item).toMatchObject({
        id: first.id,
        name: 'crème fraîche',
        quantity: 1.2,
        unit: 'l',
        expiresOn: '2027-01-02',
      });
      // A later date, or none: the nearest stays.
      db.pantry.add(
        product({ name: 'crème fraîche', quantity: 10, unit: 'cl', expiresOn: '2027-01-09' }),
      );
      db.pantry.add(product({ name: 'crème fraîche', quantity: 10, unit: 'cl' }));
      expect(itemOf(first.id)).toMatchObject({ quantity: 1.4, unit: 'l', expiresOn: '2027-01-02' });
      expect(db.pantry.list()).toHaveLength(1);
    });

    it('takes the date of the product added when the one there has none', () => {
      const first = db.pantry.add(product()).item;
      db.pantry.add(product({ expiresOn: '2027-01-03' }));
      expect(itemOf(first.id).expiresOn).toBe('2027-01-03');
    });

    it('keeps two products without a quantity as one', () => {
      const first = db.pantry.add(product({ name: 'riz', quantity: null, place: 'pantry' }));
      const second = db.pantry.add(product({ name: 'Riz', quantity: null, place: 'pantry' }));
      expect(second).toMatchObject({ merged: true, item: { id: first.item.id, quantity: null } });
    });

    it('adds a line for another place, units that do not go together, a quantity and none', () => {
      db.pantry.add(product({ name: 'persil', quantity: 1, unit: 'botte' }));
      db.pantry.add(product({ name: 'persil', quantity: 20, unit: 'g' }));
      db.pantry.add(product({ name: 'persil', quantity: null }));
      db.pantry.add(product({ name: 'persil', quantity: 1, unit: 'botte', place: 'freezer' }));
      expect(db.pantry.list()).toHaveLength(4);
    });

    it('refuses a staple, an invalid product, and a new line beyond the ceiling', () => {
      expect(refusal(() => db.pantry.add(product({ name: 'Huile d’olive' })))).toBe(
        'always_in_stock',
      );
      expect(refusal(() => db.pantry.add(product({ name: ' ' })))).toBe('invalid');
      expect(refusal(() => db.pantry.add(product({ quantity: null, unit: 'g' })))).toBe('invalid');
      expect(refusal(() => db.pantry.add(product({ expiresOn: '2027-02-30' })))).toBe('invalid');
      for (let index = 0; index < MAX_PANTRY_ITEMS; index++) {
        db.pantry.add(product({ name: `produit ${String(index)}` }));
      }
      expect(refusal(() => db.pantry.add(product({ name: 'un de trop' })))).toBe('full');
      // Adding to a product already there adds no line.
      expect(db.pantry.add(product({ name: 'produit 0' })).merged).toBe(true);
      expect(db.pantry.count()).toBe(MAX_PANTRY_ITEMS);
    });
  });

  describe('list', () => {
    it('sorts by place, then the dates first, the nearest first, then by name', () => {
      db.pantry.add(product({ name: 'riz', place: 'pantry' }));
      db.pantry.add(product({ name: 'yaourts', expiresOn: '2027-01-08' }));
      db.pantry.add(product({ name: 'beurre' }));
      db.pantry.add(product({ name: 'petits pois', place: 'freezer' }));
      db.pantry.add(product({ name: 'lait', expiresOn: '2027-01-02' }));
      db.pantry.add(product({ name: 'Abricots' }));
      expect(db.pantry.list().map(({ name }) => name)).toEqual([
        'lait',
        'yaourts',
        'Abricots',
        'beurre',
        'petits pois',
        'riz',
      ]);
    });
  });

  describe('update', () => {
    it('changes the name, the quantity, the unit, the place and the date', () => {
      const { id } = db.pantry.add(product()).item;
      const changed = db.pantry.update(id, {
        name: 'Courgettes bio',
        quantity: 500,
        unit: 'grammes',
        place: 'freezer',
        expiresOn: '2027-01-04',
      });
      expect(changed).toMatchObject({
        id,
        name: 'Courgettes bio',
        quantity: 500,
        unit: 'g',
        place: 'freezer',
        expiresOn: '2027-01-04',
      });
      expect(db.pantry.update(id, { expiresOn: null })?.expiresOn).toBeNull();
      // Without a quantity, no unit.
      expect(db.pantry.update(id, { quantity: null })).toMatchObject({
        quantity: null,
        unit: null,
      });
    });

    it('removes the product when its quantity falls to 0', () => {
      const { id } = db.pantry.add(product()).item;
      expect(db.pantry.update(id, { quantity: 0 })).toBeNull();
      expect(db.pantry.get(id)).toBeUndefined();
    });

    it('refuses a product not there, a staple, a unit without a quantity', () => {
      const { id } = db.pantry.add(product({ quantity: null })).item;
      expect(refusal(() => db.pantry.update(UNKNOWN_ID, { quantity: 1 }))).toBe('not_found');
      expect(refusal(() => db.pantry.update(id, { name: 'sel' }))).toBe('always_in_stock');
      expect(refusal(() => db.pantry.update(id, { unit: 'g' }))).toBe('invalid');
      expect(refusal(() => db.pantry.update(id, { name: '' }))).toBe('invalid');
    });
  });

  describe('remove and use', () => {
    it('removes a product, false when it is not there', () => {
      const { id } = db.pantry.add(product()).item;
      expect(db.pantry.remove(id)).toBe(true);
      expect(db.pantry.remove(id)).toBe(false);
    });

    it('takes what was used, in the unit of each product, null taking all, in one transaction', () => {
      const poulet = db.pantry.add(product({ name: 'poulet', quantity: 1, unit: 'kg' })).item;
      const courgettes = db.pantry.add(product()).item;
      const parmesan = db.pantry.add(product({ name: 'parmesan', quantity: null })).item;
      const lait = db.pantry.add(product({ name: 'lait', quantity: 1, unit: 'l' })).item;
      expect(
        db.pantry.use([
          { id: poulet.id, quantity: 600, unit: 'g' },
          { id: courgettes.id, quantity: 2, unit: null },
          { id: parmesan.id, quantity: null, unit: null },
          { id: lait.id, quantity: 150, unit: 'cl' },
          { id: UNKNOWN_ID, quantity: 1, unit: null },
        ]),
      ).toEqual({ removed: 3, updated: 1, missing: 1 });
      expect(itemOf(poulet.id)).toMatchObject({ quantity: 0.4, unit: 'kg' });
      expect(db.pantry.list().map(({ id }) => id)).toEqual([poulet.id]);
    });

    it('removes a product without a quantity even when a quantity is given', () => {
      const parmesan = db.pantry.add(product({ name: 'parmesan', quantity: null })).item;
      expect(db.pantry.use([{ id: parmesan.id, quantity: 50, unit: 'g' }])).toEqual({
        removed: 1,
        updated: 0,
        missing: 0,
      });
    });
  });

  describe('use, the unit sent', () => {
    it('takes in the unit sent, the product written in another since', () => {
      const flour = db.pantry.add(product({ name: 'semoule', quantity: 500, unit: 'g' })).item;
      // Added to meanwhile: 500 g and 500 g read 1 kg.
      db.pantry.add(product({ name: 'semoule', quantity: 500, unit: 'g' }));
      expect(db.pantry.use([{ id: flour.id, quantity: 500, unit: 'g' }])).toEqual({
        removed: 0,
        updated: 1,
        missing: 0,
      });
      expect(itemOf(flour.id)).toMatchObject({ quantity: 0.5, unit: 'kg' });
    });

    it('leaves a product whose unit does not go with the one sent, counted missing', () => {
      const parsley = db.pantry.add(product({ name: 'persil', quantity: 1, unit: 'botte' })).item;
      expect(db.pantry.use([{ id: parsley.id, quantity: 20, unit: 'g' }])).toEqual({
        removed: 0,
        updated: 0,
        missing: 1,
      });
      expect(itemOf(parsley.id)).toMatchObject({ quantity: 1, unit: 'botte' });
    });

    it('removes a product whose rest, to the thousandth, is nothing', () => {
      const rice = db.pantry.add(product({ name: 'riz', quantity: 100, unit: 'g' })).item;
      expect(db.pantry.use([{ id: rice.id, quantity: 99.9996, unit: 'g' }])).toMatchObject({
        removed: 1,
      });
      expect(db.pantry.get(rice.id)).toBeUndefined();
    });
  });

  describe('links of « Courses »', () => {
    function shoppingItem(text: string): string {
      const list = db.lists.create('Courses');
      const [added] = db.lists.addItems(list.id, [text]);
      if (added === undefined) throw new Error('No item.');
      return added.id;
    }

    it('takes back what a link says from the linked product, even moved, then erases the link', () => {
      const itemId = shoppingItem('4 œufs');
      const { item } = db.pantry.add(product({ name: 'œufs', quantity: 6 }));
      db.pantry.link(itemId, item.id, { quantity: 4, unit: null });
      db.pantry.update(item.id, { place: 'pantry' });
      expect(db.pantry.unlink(itemId)).toEqual({
        action: 'removed',
        name: 'œufs',
        place: 'pantry',
        quantity: 4,
        unit: null,
      });
      expect(itemOf(item.id).quantity).toBe(2);
      // The link is gone: a second uncheck takes nothing.
      expect(db.pantry.unlink(itemId)).toBeNull();
    });

    it('removes the product when what the link took back leaves nothing', () => {
      const itemId = shoppingItem('500 g semoule');
      const { item } = db.pantry.add(product({ name: 'semoule', quantity: 0.5, unit: 'kg' }));
      db.pantry.link(itemId, item.id, { quantity: 500, unit: 'g' });
      expect(db.pantry.unlink(itemId)).toMatchObject({
        action: 'removed',
        quantity: 500,
        unit: 'g',
      });
      expect(db.pantry.get(item.id)).toBeUndefined();
    });

    it('removes a product added without a quantity while it still has none', () => {
      const itemId = shoppingItem('riz');
      const { item } = db.pantry.add(product({ name: 'riz', quantity: null }));
      db.pantry.link(itemId, item.id, { quantity: null, unit: null });
      expect(db.pantry.unlink(itemId)).toMatchObject({ action: 'removed', quantity: null });
      expect(db.pantry.get(item.id)).toBeUndefined();
    });

    it('leaves a product it cannot take from, and does nothing for a product gone', () => {
      const first = shoppingItem('4 œufs');
      const { item } = db.pantry.add(product({ name: 'œufs', quantity: 6 }));
      db.pantry.link(first, item.id, { quantity: 4, unit: null });
      db.pantry.update(item.id, { quantity: null });
      expect(db.pantry.unlink(first)).toBeNull();
      expect(db.pantry.get(item.id)).toBeDefined();

      const list = db.lists.list().find(({ name }) => name === 'Courses');
      const [second] = db.lists.addItems(list?.id ?? '', ['2 courgettes']);
      const courgettes = db.pantry.add(product()).item;
      db.pantry.link(second?.id ?? '', courgettes.id, { quantity: 2, unit: null });
      db.pantry.remove(courgettes.id);
      expect(db.pantry.unlink(second?.id ?? '')).toBeNull();
    });

    it('goes with the item of the list, the product staying', () => {
      const itemId = shoppingItem('4 œufs');
      const { item } = db.pantry.add(product({ name: 'œufs', quantity: 4 }));
      db.pantry.link(itemId, item.id, { quantity: 4, unit: null });
      const list = db.lists.list().find(({ name }) => name === 'Courses');
      db.lists.setItemChecked(list?.id ?? '', itemId, true);
      db.lists.clearChecked(list?.id ?? '');
      expect(db.pantry.unlink(itemId)).toBeNull();
      expect(itemOf(item.id).quantity).toBe(4);
    });
  });
});
