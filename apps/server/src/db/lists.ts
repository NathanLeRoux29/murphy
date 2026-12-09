import {
  MAX_LISTS,
  MAX_LIST_ITEM_LENGTH,
  MAX_LIST_ITEMS_PER_LIST,
  MAX_LIST_NAME_LENGTH,
  cleanListText,
  listNameKey,
  type List,
  type ListItem,
  type ListSummary,
} from '@murphy/shared';
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { listItems, lists } from './schema';

/**
 * Why the lists refused a write: a name or a text they do not take (`invalid_name`,
 * `invalid_text`), a name another list already holds (`name_taken`), a full shelf of lists or a
 * full list (`lists_full`, `items_full`), or something that is not there (`list_not_found`,
 * `item_not_found`).
 */
export type ListRefusal =
  | 'invalid_name'
  | 'invalid_text'
  | 'name_taken'
  | 'lists_full'
  | 'items_full'
  | 'list_not_found'
  | 'item_not_found';

/** A write the lists refused, nothing written: its message is French, for the owner. */
export class ListError extends Error {
  constructor(
    readonly reason: ListRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'ListError';
  }
}

export const INVALID_LIST_NAME = `Le nom doit contenir entre 1 et ${String(MAX_LIST_NAME_LENGTH)} caractères.`;
export const INVALID_ITEM_TEXT = `L'élément doit contenir entre 1 et ${String(MAX_LIST_ITEM_LENGTH)} caractères.`;
const LIST_NAME_TAKEN = 'Une liste porte déjà ce nom.';
const LISTS_FULL = `Tu as ${String(MAX_LISTS)} listes : supprime d'abord une liste.`;
const LIST_ITEMS_FULL = `Cette liste est pleine (${String(MAX_LIST_ITEMS_PER_LIST)} éléments) : supprime d'abord des éléments.`;
const LIST_ITEMS_OVERFLOW = `Cet ajout dépasserait la limite de ${String(MAX_LIST_ITEMS_PER_LIST)} éléments par liste : rien n'est ajouté.`;
export const LIST_NOT_FOUND = 'Liste introuvable.';
export const LIST_ITEM_NOT_FOUND = 'Élément introuvable.';

type ListRow = typeof lists.$inferSelect;
type ItemRow = typeof listItems.$inferSelect;

/** How many code points a text holds (an emoji counts for 1, even though JavaScript sees 2). */
function points(text: string): number {
  return Array.from(text).length;
}

/** The name of a list, cleaned and checked: format, then length, in code points. */
function checkedName(name: string): string {
  const cleaned = cleanListText(name);
  const length = points(cleaned);
  if (length < 1 || length > MAX_LIST_NAME_LENGTH) {
    throw new ListError('invalid_name', INVALID_LIST_NAME);
  }
  return cleaned;
}

/** The text of an item, cleaned and checked: format, then length, in code points. */
function checkedText(text: string): string {
  const cleaned = cleanListText(text);
  const length = points(cleaned);
  if (length < 1 || length > MAX_LIST_ITEM_LENGTH) {
    throw new ListError('invalid_text', INVALID_ITEM_TEXT);
  }
  return cleaned;
}

function toList(row: ListRow): List {
  return {
    id: row.id,
    name: row.name,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function toItem(row: ItemRow): ListItem {
  return {
    id: row.id,
    listId: row.listId,
    text: row.text,
    checked: row.checked,
    checkedAt: row.checkedAt === null ? null : new Date(row.checkedAt).toISOString(),
  };
}

export interface ListStore {
  /** Every list, the most recently touched first, with its counts of items to do and in all. */
  list(): ListSummary[];
  /** A list, its to-do items in order, then its checked ones; `undefined` when there is none. */
  get(id: string): { list: List; items: ListItem[] } | undefined;
  /** A list created by the owner; refused when a name is taken or the shelf of lists is full. */
  create(name: string): List;
  /** A list renamed, its name unique without case nor accents, its own name included. */
  rename(id: string, name: string): List;
  /** Removes a list and its items: `false` when there was none. */
  remove(id: string): boolean;
  /**
   * Items added at the end of the to-do ones, in the order given, all of them or none: refused
   * whole when a text is invalid or the addition would go past the ceiling of the list.
   */
  addItems(id: string, texts: readonly string[]): ListItem[];
  /** Changes the text of an item, its place and its state kept. */
  setItemText(listId: string, itemId: string, text: string): ListItem;
  /**
   * Checks an item (among the checked ones, the most recently checked first) or unchecks it (at
   * the end of the to-do ones). Checking an already checked item changes nothing.
   */
  setItemChecked(listId: string, itemId: string, checked: boolean): ListItem;
  /** Removes an item: `false` when the list holds none with that identifier. */
  removeItem(listId: string, itemId: string): boolean;
  /** Removes every checked item of a list, the to-do ones untouched: how many went. */
  clearChecked(id: string): number;
}

/**
 * `afterErase` runs once text has left the base (a list removed or renamed, an item removed or
 * rewritten, the checked ones emptied), outside any transaction: it takes the text out of the
 * write-ahead log too.
 */
export function createListStore(
  db: DrizzleDb,
  now: () => number,
  newId: () => string,
  afterErase: () => void,
): ListStore {
  function findList(id: string): ListRow | undefined {
    return db.select().from(lists).where(eq(lists.id, id)).get();
  }

  function requireList(id: string): ListRow {
    const row = findList(id);
    if (row === undefined) throw new ListError('list_not_found', LIST_NOT_FOUND);
    return row;
  }

  /** The item of a list, and only of it: an identifier of another list is unknown to this one. */
  function findItem(listId: string, itemId: string): ItemRow | undefined {
    return db
      .select()
      .from(listItems)
      .where(and(eq(listItems.listId, listId), eq(listItems.id, itemId)))
      .get();
  }

  function requireItem(listId: string, itemId: string): ItemRow {
    const row = findItem(listId, itemId);
    if (row === undefined) throw new ListError('item_not_found', LIST_ITEM_NOT_FOUND);
    return row;
  }

  function listCount(): number {
    return db.select({ total: count() }).from(lists).get()?.total ?? 0;
  }

  function itemCount(listId: string): number {
    return (
      db.select({ total: count() }).from(listItems).where(eq(listItems.listId, listId)).get()
        ?.total ?? 0
    );
  }

  /** Whether a list other than `exceptId` already holds the key of `name`. */
  function nameTaken(name: string, exceptId?: string): boolean {
    const key = listNameKey(name);
    const found = db
      .select({ id: lists.id })
      .from(lists)
      .where(
        exceptId === undefined
          ? eq(lists.nameKey, key)
          : and(eq(lists.nameKey, key), sql`${lists.id} <> ${exceptId}`),
      )
      .get();
    return found !== undefined;
  }

  /** The position just past the last one of a list. */
  function nextPosition(listId: string): number {
    return (
      (db
        .select({ last: sql<number>`COALESCE(MAX(${listItems.position}), 0)` })
        .from(listItems)
        .where(eq(listItems.listId, listId))
        .get()?.last ?? 0) + 1
    );
  }

  function touch(listId: string): void {
    db.update(lists).set({ updatedAt: now() }).where(eq(lists.id, listId)).run();
  }

  /** The to-do items of a list, in order, then the checked ones, the most recently checked first. */
  function itemsInOrder(listId: string): ListItem[] {
    const toDo = db
      .select()
      .from(listItems)
      .where(and(eq(listItems.listId, listId), eq(listItems.checked, false)))
      .orderBy(asc(listItems.position))
      .all();
    const checked = db
      .select()
      .from(listItems)
      .where(and(eq(listItems.listId, listId), eq(listItems.checked, true)))
      .orderBy(desc(listItems.position))
      .all();
    return [...toDo, ...checked].map(toItem);
  }

  return {
    list() {
      const rows = db.select().from(lists).orderBy(desc(lists.updatedAt)).all();
      const todo = new Map(
        db
          .select({ listId: listItems.listId, todo: count() })
          .from(listItems)
          .where(eq(listItems.checked, false))
          .groupBy(listItems.listId)
          .all()
          .map(({ listId, todo }) => [listId, todo]),
      );
      const total = new Map(
        db
          .select({ listId: listItems.listId, total: count() })
          .from(listItems)
          .groupBy(listItems.listId)
          .all()
          .map(({ listId, total }) => [listId, total]),
      );
      return rows.map((row) => ({
        ...toList(row),
        todoCount: todo.get(row.id) ?? 0,
        itemCount: total.get(row.id) ?? 0,
      }));
    },
    get(id) {
      const row = findList(id);
      if (row === undefined) return undefined;
      return { list: toList(row), items: itemsInOrder(id) };
    },
    create(name) {
      const checked = checkedName(name);
      return db.transaction(() => {
        if (listCount() >= MAX_LISTS) throw new ListError('lists_full', LISTS_FULL);
        if (nameTaken(checked)) throw new ListError('name_taken', LIST_NAME_TAKEN);
        const timestamp = now();
        const row = db
          .insert(lists)
          .values({
            id: newId(),
            name: checked,
            nameKey: listNameKey(checked),
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning()
          .get();
        return toList(row);
      });
    },
    rename(id, name) {
      const checked = checkedName(name);
      const renamed = db.transaction(() => {
        const row = requireList(id);
        if (nameTaken(checked, row.id)) throw new ListError('name_taken', LIST_NAME_TAKEN);
        if (row.name === checked) return { row, changed: false };
        db.update(lists)
          .set({ name: checked, nameKey: listNameKey(checked), updatedAt: now() })
          .where(eq(lists.id, id))
          .run();
        return { row: requireList(id), changed: true };
      });
      // The old name left the base.
      if (renamed.changed) afterErase();
      return toList(renamed.row);
    },
    remove(id) {
      const removed = db.transaction(
        () => db.delete(lists).where(eq(lists.id, id)).run().changes > 0,
      );
      if (removed) afterErase();
      return removed;
    },
    addItems(id, texts) {
      const checked = texts.map(checkedText);
      const added = db.transaction(() => {
        const list = requireList(id);
        const total = itemCount(list.id);
        if (total + checked.length > MAX_LIST_ITEMS_PER_LIST) {
          throw new ListError(
            'items_full',
            checked.length === 1 ? LIST_ITEMS_FULL : LIST_ITEMS_OVERFLOW,
          );
        }
        let position = nextPosition(list.id) - 1;
        const rows = checked.map((text) => {
          position += 1;
          return db
            .insert(listItems)
            .values({
              id: newId(),
              listId: list.id,
              text,
              checked: false,
              position,
              checkedAt: null,
            })
            .returning()
            .get();
        });
        touch(list.id);
        return rows.map(toItem);
      });
      return added;
    },
    setItemText(listId, itemId, text) {
      const checked = checkedText(text);
      const written = db.transaction(() => {
        requireList(listId);
        const row = requireItem(listId, itemId);
        if (row.text === checked) return { row, changed: false };
        db.update(listItems).set({ text: checked }).where(eq(listItems.id, itemId)).run();
        touch(listId);
        return { row: requireItem(listId, itemId), changed: true };
      });
      // The old text left the base.
      if (written.changed) afterErase();
      return toItem(written.row);
    },
    setItemChecked(listId, itemId, checked) {
      return db.transaction(() => {
        requireList(listId);
        const row = requireItem(listId, itemId);
        if (row.checked === checked) return toItem(row);
        // Unchecked again: the item comes back, at the end of the to-do ones. Checked: it takes
        // the position just past the last one, which keeps the checked ones in the check order.
        db.update(listItems)
          .set({
            checked,
            checkedAt: checked ? now() : null,
            position: nextPosition(listId),
          })
          .where(eq(listItems.id, itemId))
          .run();
        touch(listId);
        return toItem(requireItem(listId, itemId));
      });
    },
    removeItem(listId, itemId) {
      const removed = db.transaction(() => {
        if (findItem(listId, itemId) === undefined) return false;
        db.delete(listItems)
          .where(and(eq(listItems.listId, listId), eq(listItems.id, itemId)))
          .run();
        touch(listId);
        return true;
      });
      if (removed) afterErase();
      return removed;
    },
    clearChecked(id) {
      const removed = db.transaction(() => {
        requireList(id);
        const changes = db
          .delete(listItems)
          .where(and(eq(listItems.listId, id), eq(listItems.checked, true)))
          .run().changes;
        if (changes > 0) touch(id);
        return changes;
      });
      if (removed > 0) afterErase();
      return removed;
    },
  };
}
