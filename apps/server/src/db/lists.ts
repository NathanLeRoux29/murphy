import {
  aisleSchema,
  cleanListText,
  MAX_LISTS,
  MAX_LIST_ITEM_LENGTH,
  MAX_LIST_ITEMS_PER_LIST,
  MAX_LIST_NAME_LENGTH,
  TODO_LIST_NAME,
  type Aisle,
  listItemTextSchema,
  listNameKey,
  listNameSchema,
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
 * full list (`lists_full`, `items_full`), something that is not there (`list_not_found`,
 * `item_not_found`), the fixed list « À faire », never renamed nor removed (`fixed_list`), or an
 * aisle not among `AISLES` (`invalid_aisle`).
 */
export type ListRefusal =
  | 'invalid_name'
  | 'invalid_text'
  | 'invalid_aisle'
  | 'name_taken'
  | 'lists_full'
  | 'items_full'
  | 'list_not_found'
  | 'item_not_found'
  | 'fixed_list';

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
export const INVALID_AISLE = 'Rayon inconnu.';
const LIST_NAME_TAKEN = 'Une liste porte déjà ce nom.';
const LISTS_FULL = `Tu as ${String(MAX_LISTS)} listes : supprime d'abord une liste.`;
const LIST_ITEMS_FULL = `Cette liste est pleine (${String(MAX_LIST_ITEMS_PER_LIST)} éléments) : supprime d'abord des éléments.`;
export const LIST_ITEMS_OVERFLOW = `Cet ajout dépasserait la limite de ${String(MAX_LIST_ITEMS_PER_LIST)} éléments par liste : rien n'est ajouté.`;
export const LIST_NOT_FOUND = 'Liste introuvable.';
export const LIST_ITEM_NOT_FOUND = 'Élément introuvable.';
export const FIXED_LIST = `La liste « ${TODO_LIST_NAME} » est fixe : elle ne peut être ni renommée ni supprimée.`;

type ListRow = typeof lists.$inferSelect;
type ItemRow = typeof listItems.$inferSelect;

/** The name of a list, cleaned and checked once, by the shared schema. */
function checkedName(name: string): string {
  const parsed = listNameSchema.safeParse(name);
  if (!parsed.success) throw new ListError('invalid_name', INVALID_LIST_NAME);
  return parsed.data;
}

/** The text of an item, cleaned and checked once, by the shared schema. */
function checkedText(text: string): string {
  const parsed = listItemTextSchema.safeParse(text);
  if (!parsed.success) throw new ListError('invalid_text', INVALID_ITEM_TEXT);
  return parsed.data;
}

/** An aisle, or none, checked by the shared schema. */
function checkedAisle(aisle: Aisle | null): Aisle | null {
  if (aisle === null) return null;
  const parsed = aisleSchema.safeParse(aisle);
  if (!parsed.success) throw new ListError('invalid_aisle', INVALID_AISLE);
  return parsed.data;
}

/** An item to add: its text alone, or its text and its aisle. */
type NewListItem = string | { text: string; aisle: Aisle | null };

/** The text and the aisle of an item to add, checked. */
function checkedItem(item: NewListItem): { text: string; aisle: Aisle | null } {
  return typeof item === 'string'
    ? { text: checkedText(item), aisle: null }
    : { text: checkedText(item.text), aisle: checkedAisle(item.aisle) };
}

function toList(row: ListRow): List {
  return {
    id: row.id,
    name: row.name,
    fixed: row.fixed,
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
    aisle: row.aisle === null ? null : aisleSchema.parse(row.aisle),
  };
}

export interface ListStore {
  /**
   * Every list, the fixed one « À faire » first, then the most recently touched first, with its
   * counts of items to do and in all.
   */
  list(): ListSummary[];
  /** A list, its to-do items in order, then its checked ones; `undefined` when there is none. */
  get(id: string): { list: List; items: ListItem[] } | undefined;
  /** A list created by the owner; refused when a name is taken or the shelf of lists is full. */
  create(name: string): List;
  /**
   * A list renamed, its name unique without case nor accents, its own name included; the fixed
   * list is refused.
   */
  rename(id: string, name: string): List;
  /** Removes a list and its items: `false` when there was none; the fixed list is refused. */
  remove(id: string): boolean;
  /**
   * Items added at the end of the to-do ones, in the order given, all of them or none: refused
   * whole when a text is invalid or the new items would go past the ceiling of the list. Never a
   * second copy of an item still to do (#518, #538): a text that matches one, whatever its case,
   * its accents or its spaces (`listNameKey`), gives it back instead, and a text named twice
   * counts once; an item only checked comes back as a new one to do. One item per distinct text,
   * in the order given: the one already there, or the one added. An item may come with its aisle:
   * the one already there takes it when it has none, and keeps its own otherwise.
   */
  addItems(id: string, items: readonly NewListItem[]): ListItem[];
  /** Changes the text of an item, its place and its state kept. */
  setItemText(listId: string, itemId: string, text: string): ListItem;
  /** Changes the aisle of an item, or takes it away (`null`), its text, place and state kept. */
  setItemAisle(listId: string, itemId: string, aisle: Aisle | null): ListItem;
  /**
   * Checks an item (among the checked ones, the most recently checked first) or unchecks it (at
   * the end of the to-do ones). Checking an already checked item changes nothing.
   */
  setItemChecked(listId: string, itemId: string, checked: boolean): ListItem;
  /**
   * Removes an item: `false` when the list holds none with that identifier; refused when the list
   * is not there.
   */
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

  /** The fixed list « À faire » is never renamed nor removed. */
  function refuseFixed(row: ListRow): void {
    if (row.fixed) throw new ListError('fixed_list', FIXED_LIST);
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
      const rows = db.select().from(lists).orderBy(desc(lists.fixed), desc(lists.updatedAt)).all();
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
        refuseFixed(row);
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
      const removed = db.transaction(() => {
        const row = findList(id);
        if (row === undefined) return false;
        refuseFixed(row);
        return db.delete(lists).where(eq(lists.id, id)).run().changes > 0;
      });
      if (removed) afterErase();
      return removed;
    },
    addItems(id, items) {
      const checked = items.map(checkedItem);
      return db.transaction(() => {
        const list = requireList(id);
        const toDo = new Map<string, ListItem>();
        for (const item of itemsInOrder(list.id)) {
          const key = listNameKey(item.text);
          if (!item.checked && !toDo.has(key)) toDo.set(key, item);
        }
        // Each distinct text: the item still to do it matches, or a new one.
        type Wanted =
          { kept: ListItem; aisle: Aisle | null } | { text: string; aisle: Aisle | null };
        const wanted = new Map<string, Wanted>();
        for (const { text, aisle } of checked) {
          const key = listNameKey(text);
          if (wanted.has(key)) continue;
          const kept = toDo.get(key);
          wanted.set(key, kept === undefined ? { text, aisle } : { kept, aisle });
        }
        const entries = [...wanted.values()];
        const fresh = entries.filter((entry) => 'text' in entry).length;
        if (itemCount(list.id) + fresh > MAX_LIST_ITEMS_PER_LIST) {
          throw new ListError('items_full', fresh === 1 ? LIST_ITEMS_FULL : LIST_ITEMS_OVERFLOW);
        }
        let position = nextPosition(list.id);
        const added = entries.map((entry) => {
          if ('kept' in entry) {
            // Met again with an aisle: it takes it when it has none.
            if (entry.kept.aisle !== null || entry.aisle === null) return entry.kept;
            db.update(listItems)
              .set({ aisle: entry.aisle })
              .where(eq(listItems.id, entry.kept.id))
              .run();
            return { ...entry.kept, aisle: entry.aisle };
          }
          const row = db
            .insert(listItems)
            .values({
              id: newId(),
              listId: list.id,
              text: entry.text,
              checked: false,
              position: position++,
              checkedAt: null,
              aisle: entry.aisle,
            })
            .returning()
            .get();
          return toItem(row);
        });
        // All already there: the list is left as it was.
        if (fresh > 0) touch(list.id);
        return added;
      });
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
    setItemAisle(listId, itemId, aisle) {
      const checked = checkedAisle(aisle);
      return db.transaction(() => {
        requireList(listId);
        const row = requireItem(listId, itemId);
        if (row.aisle === checked) return toItem(row);
        db.update(listItems).set({ aisle: checked }).where(eq(listItems.id, itemId)).run();
        touch(listId);
        return toItem(requireItem(listId, itemId));
      });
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
        requireList(listId);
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

/** The articles and possessives of French a name of list may begin with, dropped once by the search. */
const LEADING_ARTICLES = [
  'le',
  'la',
  'les',
  'mon',
  'ma',
  'mes',
  'ton',
  'ta',
  'tes',
  'notre',
  'nos',
];

/**
 * The key of a name without the article or the possessive of French it begins with, when it
 * carries one; `undefined` when it does not, or when nothing is left. Both apostrophes stand
 * for « l' »: the straight one a keyboard types, and the typographic one (U+2019) a text may
 * carry.
 */
function withoutLeadingArticle(key: string): string | undefined {
  const withoutL =
    key.startsWith("l'") || key.startsWith('l’') ? key.slice("l'".length).trim() : '';
  if (withoutL !== '') return withoutL;
  for (const article of LEADING_ARTICLES) {
    const rest = key.startsWith(`${article} `) ? key.slice(article.length + 1).trim() : '';
    if (rest !== '') return rest;
  }
  return undefined;
}

/**
 * The lists of the owner the name may name, whatever the case or the accents of it, with what
 * the listing of the lists says of them. The one its exact name names first: two lists cannot
 * share a name, the base holding the names unique without case nor accents, and a list really
 * named with an article answers to its exact name (« Les Misérables »). Once nothing matches, a
 * leading article or possessive of French is dropped from the name — « les courses » aims at
 * « Courses » — and the lists are then compared by their names without their own: « mes courses »
 * may meet both « Courses » and « Les courses », and choosing for the model is not the tool's to
 * do. One match at most, then, or several for the caller to refuse as ambiguous.
 */
function listMatches(store: ListStore, name: string): ListSummary[] {
  const key = listNameKey(cleanListText(name));
  const lists = store.list();
  const exact = lists.find((list) => listNameKey(list.name) === key);
  if (exact !== undefined) return [exact];
  const bare = withoutLeadingArticle(key);
  if (bare === undefined) return [];
  return lists.filter(
    (list) => (withoutLeadingArticle(listNameKey(list.name)) ?? listNameKey(list.name)) === bare,
  );
}

/**
 * The list of the owner its name names, when exactly one does; otherwise the lists it may name:
 * none, or several once the articles are dropped, which the caller refuses without choosing. The
 * one search by name, the tools' and the shopping's (`POST /meals/shopping`).
 */
export function listByName(
  store: ListStore,
  name: string,
): { list: ListSummary } | { matches: ListSummary[] } {
  const matches = listMatches(store, name);
  const [only] = matches;
  return matches.length === 1 && only !== undefined ? { list: only } : { matches };
}
