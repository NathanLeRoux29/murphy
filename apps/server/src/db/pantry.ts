import {
  alwaysInStock,
  type Amount,
  MAX_PANTRY_ITEMS,
  MAX_PANTRY_NAME_LENGTH,
  mergePantryAmount,
  PANTRY_PLACES,
  pantryAddRequestSchema,
  pantryPlaceSchema,
  pantryUnit,
  pantryUpdateRequestSchema,
  ingredientNameKey,
  subtractAmounts,
  type PantryCheckEffect,
  type PantryItem,
  type PantryPlace,
  type PantryUpdateRequest,
  type PantryUseResponse,
} from '@murphy/shared';
import { count, eq } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { pantryItems, pantryListLinks } from './schema';

/**
 * Why the stock refused a write: a product it does not take (`invalid`), a staple, supposed always
 * there (`always_in_stock`), a full stock (`full`), a product that is not there (`not_found`).
 */
export type PantryRefusal = 'invalid' | 'always_in_stock' | 'full' | 'not_found';

/** A write the stock refused, nothing written: its message is French, for the owner. */
export class PantryError extends Error {
  constructor(
    readonly reason: PantryRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'PantryError';
  }
}

export const INVALID_PANTRY_ITEM = `Un produit a un nom de 1 à ${String(MAX_PANTRY_NAME_LENGTH)} caractères, une quantité positive ou aucune, une unité seulement avec une quantité, un endroit (frigo, congélateur ou placard) et une date AAAA-MM-JJ ou aucune.`;
export const ALWAYS_IN_STOCK =
  'Les produits de base (sel, poivre, huile, vinaigre, épices, sucre, farine) sont supposés toujours là : ajoute-les à « Courses » quand ils manquent.';
export const PANTRY_FULL = `Le placard compte déjà ${String(MAX_PANTRY_ITEMS)} produits : retire d'abord des produits.`;
export const PANTRY_ITEM_NOT_FOUND = 'Produit introuvable.';

type ItemRow = typeof pantryItems.$inferSelect;

/** A product to add, its place given. */
export interface NewPantryItem {
  name: string;
  quantity: number | null;
  unit: string | null;
  place: PantryPlace;
  expiresOn: string | null;
}

function toItem(row: ItemRow): PantryItem {
  return {
    id: row.id,
    name: row.name,
    quantity: row.quantity,
    unit: row.unit,
    place: pantryPlaceSchema.parse(row.place),
    expiresOn: row.expiresOn,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

/** The nearer of two dates, or the one there is. */
function nearest(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a < b ? a : b;
}

/** By place, then the dates first, the nearest first, then by name. */
function inOrder(a: PantryItem, b: PantryItem): number {
  return (
    PANTRY_PLACES.indexOf(a.place) - PANTRY_PLACES.indexOf(b.place) ||
    (a.expiresOn === null ? 1 : 0) - (b.expiresOn === null ? 1 : 0) ||
    (a.expiresOn ?? '').localeCompare(b.expiresOn ?? '') ||
    a.name.localeCompare(b.name, 'fr')
  );
}

export interface PantryStore {
  /** Every product, by place, then the dates first, the nearest first, then by name. */
  list(): PantryItem[];
  /** A product; `undefined` when it is not there. */
  get(id: string): PantryItem | undefined;
  /** How many products the stock holds. */
  count(): number;
  /**
   * Adds a product: to one of the same name (without case, accents nor simple plural), the same
   * place and a unit that goes with it, the quantities added (`mergePantryAmount`) and the nearest
   * date kept (`merged`); else as a new line. Refused: a staple (`alwaysInStock`), an invalid
   * product, and a new line beyond `MAX_PANTRY_ITEMS`.
   */
  add(item: NewPantryItem): { item: PantryItem; merged: boolean };
  /**
   * Changes a product; a quantity of 0 removes it (`null` is returned), a quantity `null` takes the
   * unit away with it. Refused: a product not there, a staple, a unit without a quantity.
   */
  update(id: string, changes: PantryUpdateRequest): PantryItem | null;
  /** Removes a product: `false` when it was not there. */
  remove(id: string): boolean;
  /**
   * Takes what a recipe used, in one transaction: each quantity in the unit sent, converted to the
   * one the product has now (`subtractAmounts`: 500 g from 1 kg leaves 0,5 kg), a product falling
   * to 0 or below, to the thousandth, removed; a quantity `null`, or any quantity from a product
   * without one, removes it all. A product no longer there, or whose unit does not go with the one
   * sent, is left untouched and counted `missing`.
   */
  use(
    items: readonly { id: string; quantity: number | null; unit: string | null }[],
  ): PantryUseResponse;
  /** Writes what a check of an item of « Courses » added to a product. */
  link(listItemId: string, pantryItemId: string, added: Amount): void;
  /**
   * Takes back what the check of an item of « Courses » added, from the product it went to, even
   * moved since, then erases the link: the product falls to what is left, or goes when nothing is.
   * A product added without a quantity goes while it still has none. `null` when there is no link,
   * the product is gone, or its quantity no longer goes with what was added (left as it is).
   */
  unlink(listItemId: string): PantryCheckEffect | null;
}

/**
 * `afterErase` runs once text has left the base (a product removed or renamed), outside any
 * transaction: it takes the text out of the write-ahead log too.
 */
export function createPantryStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): PantryStore {
  function findRow(id: string): ItemRow | undefined {
    return db.select().from(pantryItems).where(eq(pantryItems.id, id)).get();
  }

  function itemCount(): number {
    return db.select({ total: count() }).from(pantryItems).get()?.total ?? 0;
  }

  function deleteRow(id: string): boolean {
    return db.delete(pantryItems).where(eq(pantryItems.id, id)).run().changes > 0;
  }

  function setAmount(id: string, amount: Amount): void {
    db.update(pantryItems)
      .set({ quantity: amount.quantity, unit: amount.unit, updatedAt: now() })
      .where(eq(pantryItems.id, id))
      .run();
  }

  /** What is left of a product once `taken` is gone: `undefined` when it cannot be told. */
  function leftOf(row: ItemRow, taken: Amount): Amount | undefined {
    return subtractAmounts({ quantity: row.quantity, unit: row.unit }, taken);
  }

  return {
    list() {
      return db.select().from(pantryItems).all().map(toItem).sort(inOrder);
    },
    get(id) {
      const row = findRow(id);
      return row === undefined ? undefined : toItem(row);
    },
    count: itemCount,
    add(item) {
      const parsed = pantryAddRequestSchema.safeParse(item);
      if (!parsed.success) throw new PantryError('invalid', INVALID_PANTRY_ITEM);
      const checked = {
        name: parsed.data.name,
        quantity: parsed.data.quantity ?? null,
        unit: pantryUnit(parsed.data.unit ?? null),
        place: item.place,
        expiresOn: parsed.data.expiresOn ?? null,
      };
      if (alwaysInStock(checked.name)) throw new PantryError('always_in_stock', ALWAYS_IN_STOCK);
      return db.transaction(() => {
        const key = ingredientNameKey(checked.name);
        const candidates = db
          .select()
          .from(pantryItems)
          .where(eq(pantryItems.place, checked.place))
          .all()
          .filter((row) => ingredientNameKey(row.name) === key);
        for (const row of candidates) {
          const sum = mergePantryAmount(row, checked);
          if (sum === undefined) continue;
          db.update(pantryItems)
            .set({
              quantity: sum.quantity,
              unit: sum.unit,
              expiresOn: nearest(row.expiresOn, checked.expiresOn),
              updatedAt: now(),
            })
            .where(eq(pantryItems.id, row.id))
            .run();
          const merged = findRow(row.id);
          if (merged !== undefined) return { item: toItem(merged), merged: true };
        }
        if (itemCount() >= MAX_PANTRY_ITEMS) throw new PantryError('full', PANTRY_FULL);
        const timestamp = now();
        const row = db
          .insert(pantryItems)
          .values({ id: newId(), ...checked, createdAt: timestamp, updatedAt: timestamp })
          .returning()
          .get();
        return { item: toItem(row), merged: false };
      });
    },
    update(id, changes) {
      const parsed = pantryUpdateRequestSchema.safeParse(changes);
      if (!parsed.success) throw new PantryError('invalid', INVALID_PANTRY_ITEM);
      const { name, quantity, unit, place, expiresOn } = parsed.data;
      if (name !== undefined && alwaysInStock(name)) {
        throw new PantryError('always_in_stock', ALWAYS_IN_STOCK);
      }
      const written = db.transaction(() => {
        const row = findRow(id);
        if (row === undefined) throw new PantryError('not_found', PANTRY_ITEM_NOT_FOUND);
        if (quantity === 0) {
          deleteRow(id);
          return { item: null, erased: true };
        }
        const nextQuantity = quantity === undefined ? row.quantity : quantity;
        // A unit only with a quantity: taking the quantity away takes the unit with it.
        if (unit != null && nextQuantity === null) {
          throw new PantryError('invalid', INVALID_PANTRY_ITEM);
        }
        const nextUnit =
          nextQuantity === null ? null : unit === undefined ? row.unit : pantryUnit(unit);
        db.update(pantryItems)
          .set({
            ...(name === undefined ? {} : { name }),
            quantity: nextQuantity,
            unit: nextUnit,
            ...(place === undefined ? {} : { place }),
            ...(expiresOn === undefined ? {} : { expiresOn }),
            updatedAt: now(),
          })
          .where(eq(pantryItems.id, id))
          .run();
        const changed = findRow(id);
        return {
          item: changed === undefined ? null : toItem(changed),
          erased: name !== undefined && name !== row.name,
        };
      });
      // A product removed, or its old name, left the base.
      if (written.erased) afterErase();
      return written.item;
    },
    remove(id) {
      const removed = db.transaction(() => deleteRow(id));
      if (removed) afterErase();
      return removed;
    },
    use(items) {
      const counts = db.transaction(() => {
        const result = { removed: 0, updated: 0, missing: 0 };
        for (const { id, quantity, unit } of items) {
          const row = findRow(id);
          if (row === undefined) {
            result.missing++;
            continue;
          }
          if (quantity === null || row.quantity === null) {
            deleteRow(id);
            result.removed++;
            continue;
          }
          const left = leftOf(row, { quantity, unit });
          if (left === undefined) {
            result.missing++;
            continue;
          }
          if (left.quantity === null || left.quantity <= 0) {
            deleteRow(id);
            result.removed++;
            continue;
          }
          setAmount(id, left);
          result.updated++;
        }
        return result;
      });
      if (counts.removed > 0) afterErase();
      return counts;
    },
    link(listItemId, pantryItemId, added) {
      db.insert(pantryListLinks)
        .values({ listItemId, pantryItemId, quantity: added.quantity, unit: added.unit })
        .onConflictDoUpdate({
          target: pantryListLinks.listItemId,
          set: { pantryItemId, quantity: added.quantity, unit: added.unit },
        })
        .run();
    },
    unlink(listItemId) {
      const outcome = db.transaction(() => {
        const link = db
          .select()
          .from(pantryListLinks)
          .where(eq(pantryListLinks.listItemId, listItemId))
          .get();
        if (link === undefined) return null;
        db.delete(pantryListLinks).where(eq(pantryListLinks.listItemId, listItemId)).run();
        const row = findRow(link.pantryItemId);
        if (row === undefined) return null;
        const taken = { quantity: link.quantity, unit: link.unit };
        const effect = (): PantryCheckEffect => ({
          action: 'removed',
          name: row.name,
          place: pantryPlaceSchema.parse(row.place),
          ...taken,
        });
        if (taken.quantity === null) {
          if (row.quantity !== null) return null;
          deleteRow(row.id);
          return { effect: effect(), erased: true };
        }
        const left = leftOf(row, taken);
        if (left === undefined) return null;
        if (left.quantity === null || left.quantity <= 0) {
          deleteRow(row.id);
          return { effect: effect(), erased: true };
        }
        setAmount(row.id, left);
        return { effect: effect(), erased: false };
      });
      if (outcome === null) return null;
      if (outcome.erased) afterErase();
      return outcome.effect;
    },
  };
}
