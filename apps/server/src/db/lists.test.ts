import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import {
  MAX_LISTS,
  MAX_LIST_ITEM_LENGTH,
  MAX_LIST_ITEMS_PER_LIST,
  MAX_LIST_NAME_LENGTH,
  type ListItem,
} from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import { ListError, listByName, type ListRefusal } from './lists';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

/** The item at `index`, which the test knows is there. */
function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`No item at ${String(index)}.`);
  return item;
}

/** The list error `fn` throws; any other error is thrown again. */
function refusal(fn: () => unknown): ListRefusal {
  try {
    fn();
  } catch (error) {
    if (error instanceof ListError) return error.reason;
    throw error;
  }
  throw new Error('Not refused.');
}

describe('ListStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    const ids = makeIds();
    db = createDb(':memory:', {
      migrationsFolder,
      // Every write moves the clock: the writes never share a date.
      now: () => (clock += 10),
      newId: ids,
    });
  });
  afterEach(() => {
    db.close();
  });

  /** A list named `name`, with the items of `texts` still to do. */
  function seedList(name: string, texts: string[] = []): { id: string; items: ListItem[] } {
    const list = db.lists.create(name);
    const items = texts.length === 0 ? [] : db.lists.addItems(list.id, texts);
    return { id: list.id, items };
  }

  /** The lists of the owner but the fixed one, which every base holds from its migrations on. */
  function others() {
    return db.lists.list().filter((list) => !list.fixed);
  }

  /** The fixed list « À faire », which every base holds from its migrations on (#457). */
  function fixedList() {
    const found = db.lists.list().find((list) => list.fixed);
    if (found === undefined) throw new Error('No fixed list.');
    return found;
  }

  describe('the fixed list « À faire » (#457)', () => {
    it('stands in a new base, empty, marked fixed, the only one marked', () => {
      expect(db.lists.list()).toEqual([
        expect.objectContaining({ name: 'À faire', fixed: true, todoCount: 0, itemCount: 0 }),
      ]);
      const created = db.lists.create('Courses');
      expect(created.fixed).toBe(false);
      expect(db.lists.list().filter((list) => list.fixed)).toHaveLength(1);
    });

    it('comes first of the lists, whatever the others touched since', () => {
      const courses = seedList('Courses', ['Du lait']);
      db.lists.addItems(courses.id, ['Des œufs']);
      expect(db.lists.list().map((list) => list.name)).toEqual(['À faire', 'Courses']);
    });

    it('takes its name: another list cannot be called « À faire », whatever its case', () => {
      expect(refusal(() => db.lists.create('a FAIRE'))).toBe('name_taken');
    });

    it('is never renamed, not even to its own name, nor removed: the reason is said in French', () => {
      const { id } = fixedList();
      for (const fn of [
        () => db.lists.rename(id, 'Tâches'),
        () => db.lists.rename(id, 'à faire'),
        () => db.lists.remove(id),
      ]) {
        expect(refusal(fn)).toBe('fixed_list');
      }
      expect(() => db.lists.remove(id)).toThrow(
        'La liste « À faire » est fixe : elle ne peut être ni renommée ni supprimée.',
      );
      expect(db.lists.get(id)?.list).toMatchObject({ name: 'À faire', fixed: true });
    });

    it('takes, checks and gives back its items like any list', () => {
      const { id } = fixedList();
      const [plumber, garage] = db.lists.addItems(id, ['Appeler le plombier', 'Garage']);
      if (plumber === undefined || garage === undefined) throw new Error('Not added.');
      db.lists.setItemChecked(id, plumber.id, true);
      expect(db.lists.removeItem(id, garage.id)).toBe(true);
      expect(db.lists.clearChecked(id)).toBe(1);
      expect(db.lists.get(id)?.items).toEqual([]);
    });

    it('holds one fixed list at most in the base itself, beyond the store', () => {
      const uniqueDir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-lists-fixed-'));
      try {
        const file = path.join(uniqueDir, 'base.sqlite');
        createDb(file, { migrationsFolder }).close();
        const raw = new Database(file);
        expect(() =>
          raw
            .prepare(
              "INSERT INTO lists (id, name, name_key, fixed, created_at, updated_at) VALUES ('x', 'Tâches', 'taches', 1, 1, 1)",
            )
            .run(),
        ).toThrow(/UNIQUE/);
        raw.close();
      } finally {
        fs.rmSync(uniqueDir, { recursive: true, force: true });
      }
    });
  });

  describe('lists created and renamed by the owner', () => {
    it('creates a list, its name cleaned, its case and accents kept', () => {
      const list = db.lists.create('  Épicerie du  coin ');
      expect(list.name).toBe('Épicerie du coin');
      expect(list.createdAt).toBe(list.updatedAt);
      expect(db.lists.get(list.id)?.list).toEqual(list);
    });

    it('lists the lists, the most recently touched first', () => {
      const first = db.lists.create('Courses');
      const second = db.lists.create('Films');
      // Touching a list raises it: an item added moves the list to the front.
      db.lists.addItems(first.id, ['Du lait']);
      expect(others().map((list) => list.id)).toEqual([first.id, second.id]);
      expect(others()[0]).toMatchObject({ name: 'Courses', todoCount: 1, itemCount: 1 });
      expect(others()[1]).toMatchObject({ name: 'Films', todoCount: 0, itemCount: 0 });
    });

    it.each([
      ['empty', ''],
      ['made of spaces', '   '],
      ['made of hidden characters', '\u200B\u200B'],
      ['too long', 'x'.repeat(MAX_LIST_NAME_LENGTH + 1)],
    ])('refuses a %s name', (_label, name) => {
      expect(refusal(() => db.lists.create(name))).toBe('invalid_name');
      expect(others()).toEqual([]);
    });

    it('refuses a name another list already holds, without case nor accents', () => {
      db.lists.create('Courses');
      expect(refusal(() => db.lists.create('COURSES'))).toBe('name_taken');
      expect(refusal(() => db.lists.create('  courses '))).toBe('name_taken');
      db.lists.create('Crèmes');
      expect(refusal(() => db.lists.create('CREMES'))).toBe('name_taken');
      expect(refusal(() => db.lists.create('  crèmes '))).toBe('name_taken');
      // A name that only shares a beginning is not taken.
      expect(db.lists.create('Course du soir').name).toBe('Course du soir');
    });

    it('holds the uniqueness of the names in the base itself, beyond the store', () => {
      const uniqueDir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-lists-unique-'));
      try {
        const file = path.join(uniqueDir, 'base.sqlite');
        const fileDb = createDb(file, { migrationsFolder });
        fileDb.lists.create('Courses');
        fileDb.close();
        const raw = new Database(file);
        expect(() =>
          raw
            .prepare(
              "INSERT INTO lists (id, name, name_key, created_at, updated_at) VALUES ('x', 'cours', 'courses', 1, 1)",
            )
            .run(),
        ).toThrow(/UNIQUE/);
        raw.close();
      } finally {
        fs.rmSync(uniqueDir, { recursive: true, force: true });
      }
    });

    it('reads a name with an invisible character as the list it names', () => {
      const created = db.lists.create('Cour\u200Bses');
      expect(created.name).toBe('Courses');
      expect(refusal(() => db.lists.create('Courses'))).toBe('name_taken');
    });

    it('refuses a list beyond the ceiling, the fixed one counted, nothing created', () => {
      for (let index = 0; index < MAX_LISTS - 1; index += 1) {
        db.lists.create(`Liste ${String(index)}`);
      }
      expect(refusal(() => db.lists.create('Une de plus'))).toBe('lists_full');
      expect(db.lists.list()).toHaveLength(MAX_LISTS);
    });

    it('renames a list, its date of creation kept', () => {
      const list = db.lists.create('Courses');
      const renamed = db.lists.rename(list.id, '  Courses du  samedi ');
      expect(renamed.name).toBe('Courses du samedi');
      expect(renamed.createdAt).toBe(list.createdAt);
      // The clock moved for the rename: the updatedAt is later, and the list comes first.
      expect(Date.parse(renamed.updatedAt)).toBeGreaterThan(Date.parse(list.updatedAt));
      expect(others()[0]?.name).toBe('Courses du samedi');
    });

    it('refuses a rename to a name another list already holds, and keeps the old one', () => {
      db.lists.create('Courses');
      const other = db.lists.create('Idées');
      expect(refusal(() => db.lists.rename(other.id, 'courses'))).toBe('name_taken');
      expect(refusal(() => db.lists.rename(other.id, 'à FAIRE'))).toBe('name_taken');
      expect(db.lists.get(other.id)?.list.name).toBe('Idées');
      // Renaming a list to its own name is no conflict.
      expect(db.lists.rename(other.id, 'idees').name).toBe('idees');
    });

    it('refuses an invalid rename, and keeps the old name', () => {
      const list = db.lists.create('Courses');
      expect(refusal(() => db.lists.rename(list.id, '  '))).toBe('invalid_name');
      expect(db.lists.get(list.id)?.list.name).toBe('Courses');
    });

    it('refuses a rename of an unknown list', () => {
      expect(refusal(() => db.lists.rename('00000000-0000-4000-8000-0000000000ff', 'X'))).toBe(
        'list_not_found',
      );
    });

    it('removes a list and its items, and says when there was none', () => {
      const { id } = seedList('Courses', ['Du lait']);
      expect(db.lists.remove(id)).toBe(true);
      expect(db.lists.get(id)).toBeUndefined();
      expect(others()).toEqual([]);
      // The name is free again.
      expect(db.lists.create('Courses').name).toBe('Courses');
      expect(db.lists.remove('00000000-0000-4000-8000-0000000000ff')).toBe(false);
    });

    it('lets a removed list be replaced: the ceiling counts the lists still there', () => {
      for (let index = 0; index < MAX_LISTS - 1; index += 1) {
        db.lists.create(`Liste ${String(index)}`);
      }
      const first = others()[MAX_LISTS - 2];
      if (first === undefined) throw new Error('No list.');
      expect(db.lists.remove(first.id)).toBe(true);
      expect(db.lists.create('Une de plus').name).toBe('Une de plus');
    });
  });

  describe('items added to a list', () => {
    it('adds items at the end, cleaned, in the order given', () => {
      const { id } = seedList('Courses');
      const added = db.lists.addItems(id, ['  Du   lait ', '6\nœufs']);
      expect(added.map((item) => item.text)).toEqual(['Du lait', '6 œufs']);
      expect(added.every((item) => !item.checked && item.checkedAt === null)).toBe(true);
      const again = db.lists.addItems(id, ['Pain']);
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual([
        'Du lait',
        '6 œufs',
        'Pain',
      ]);
      expect(nth(again, 0).listId).toBe(id);
    });

    it.each([
      ['empty', ''],
      ['made of spaces and hidden characters', ' \u200B\u200B '],
      ['too long', 'x'.repeat(MAX_LIST_ITEM_LENGTH + 1)],
    ])('refuses a %s text, nothing added', (_label, text) => {
      const { id } = seedList('Courses', ['Du lait']);
      expect(refusal(() => db.lists.addItems(id, ['Pain', text]))).toBe('invalid_text');
      expect(db.lists.get(id)?.items).toHaveLength(1);
    });

    it('refuses an addition that would go past the ceiling, entirely', () => {
      const texts = Array.from(
        { length: MAX_LIST_ITEMS_PER_LIST - 1 },
        (_, index) => `x${String(index)}`,
      );
      const { id } = seedList('Courses', texts);
      expect(db.lists.get(id)?.items).toHaveLength(MAX_LIST_ITEMS_PER_LIST - 1);
      expect(refusal(() => db.lists.addItems(id, ['Du lait', 'Pain']))).toBe('items_full');
      expect(db.lists.get(id)?.items).toHaveLength(MAX_LIST_ITEMS_PER_LIST - 1);
      // One at a time still fits, then no more.
      expect(db.lists.addItems(id, ['Du lait'])).toHaveLength(1);
      expect(refusal(() => db.lists.addItems(id, ['Pain']))).toBe('items_full');
    });

    it('adds again once the checked ones are gone', () => {
      const { id } = seedList('Courses', ['Du lait', 'Pain']);
      const items = db.lists.get(id)?.items ?? [];
      db.lists.setItemChecked(id, nth(items, 0).id, true);
      expect(db.lists.clearChecked(id)).toBe(1);
      expect(db.lists.get(id)?.items).toHaveLength(1);
      expect(db.lists.addItems(id, ['Beurre'])).toHaveLength(1);
    });

    it('never adds a second copy of an item still to do, whatever its case, accents or spaces (#538)', () => {
      const { id } = seedList('Courses', ['Du lait', 'Pain']);
      const [lait] = db.lists.get(id)?.items ?? [];
      const added = db.lists.addItems(id, ['  DU   LAÎT ', 'Beurre', 'beurre']);
      // One item per distinct text, in the order given: the one already there, or the new one.
      expect(added.map((item) => item.text)).toEqual(['Du lait', 'Beurre']);
      expect(added[0]).toEqual(lait);
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual([
        'Du lait',
        'Pain',
        'Beurre',
      ]);
    });

    it('adds again an item only checked, as a new one to do (#538)', () => {
      const { id } = seedList('Courses', ['Du lait']);
      const lait = nth(db.lists.get(id)?.items ?? [], 0);
      db.lists.setItemChecked(id, lait.id, true);
      const [again] = db.lists.addItems(id, ['Du lait']);
      expect(again?.id).not.toBe(lait.id);
      expect(db.lists.get(id)?.items.map(({ text, checked }) => [text, checked])).toEqual([
        ['Du lait', false],
        ['Du lait', true],
      ]);
    });

    it('counts only the new items against the ceiling (#538)', () => {
      const texts = Array.from(
        { length: MAX_LIST_ITEMS_PER_LIST },
        (_, index) => `x${String(index)}`,
      );
      const { id } = seedList('Courses', texts);
      expect(db.lists.addItems(id, ['x0']).map((item) => item.text)).toEqual(['x0']);
      expect(refusal(() => db.lists.addItems(id, ['x0', 'Pain']))).toBe('items_full');
    });

    it('refuses an addition to an unknown list', () => {
      expect(refusal(() => db.lists.addItems('00000000-0000-4000-8000-0000000000ff', ['X']))).toBe(
        'list_not_found',
      );
    });
  });

  describe('items checked and unchecked', () => {
    it('tells an empty list from one where everything is checked', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain']);
      db.lists.setItemChecked(id, nth(items, 0).id, true);
      db.lists.setItemChecked(id, nth(items, 1).id, true);
      expect(others()[0]).toMatchObject({ todoCount: 0, itemCount: 2 });
      db.lists.create('Vide');
      expect(others()[0]).toMatchObject({ todoCount: 0, itemCount: 0 });
      expect(others()[1]).toMatchObject({ todoCount: 0, itemCount: 2 });
    });

    it('checks an item: it leaves the to-do for the checked ones, its date kept', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain']);
      const checked = db.lists.setItemChecked(id, nth(items, 0).id, true);
      expect(checked.checked).toBe(true);
      // The clock moved once for the creation, once for the addition, once for the check.
      expect(Date.parse(checked.checkedAt ?? '')).toBe(1_030);
      const detail = db.lists.get(id);
      if (detail === undefined) throw new Error('No list.');
      expect(detail.items.map((item) => item.text)).toEqual(['Pain', 'Du lait']);
    });

    it('orders the checked ones from the most recently checked to the oldest', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain', 'Beurre']);
      db.lists.setItemChecked(id, nth(items, 0).id, true);
      db.lists.setItemChecked(id, nth(items, 1).id, true);
      db.lists.setItemChecked(id, nth(items, 2).id, true);
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual([
        'Beurre',
        'Pain',
        'Du lait',
      ]);
    });

    it('orders the checked ones checked at the same millisecond by their check, not their insertion', () => {
      const sameMs = createDb(':memory:', {
        migrationsFolder,
        now: () => 1_000,
        newId: makeIds(),
      });
      try {
        const list = sameMs.lists.create('Courses');
        const added = sameMs.lists.addItems(list.id, ['Du lait', 'Pain']);
        // Checked in that order, within the same millisecond.
        sameMs.lists.setItemChecked(list.id, nth(added, 1).id, true);
        sameMs.lists.setItemChecked(list.id, nth(added, 0).id, true);
        expect(sameMs.lists.get(list.id)?.items.map((item) => item.text)).toEqual([
          'Du lait',
          'Pain',
        ]);
      } finally {
        sameMs.close();
      }
    });

    it('does not move an already checked item: no new date', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain']);
      const first = db.lists.setItemChecked(id, nth(items, 0).id, true);
      const again = db.lists.setItemChecked(id, nth(items, 0).id, true);
      expect(again).toEqual(first);
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual(['Pain', 'Du lait']);
    });

    it('unchecks an item: it comes back, at the end of the to-do, without a date', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain']);
      db.lists.setItemChecked(id, nth(items, 0).id, true);
      const unchecked = db.lists.setItemChecked(id, nth(items, 0).id, false);
      expect(unchecked.checked).toBe(false);
      expect(unchecked.checkedAt).toBeNull();
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual(['Pain', 'Du lait']);
    });

    it('sends an unchecked item past the items added since', () => {
      const { id, items } = seedList('Courses', ['Du lait']);
      db.lists.setItemChecked(id, nth(items, 0).id, true);
      db.lists.addItems(id, ['Pain', 'Beurre']);
      db.lists.setItemChecked(id, nth(items, 0).id, false);
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual([
        'Pain',
        'Beurre',
        'Du lait',
      ]);
    });

    it('refuses a check of an unknown item or of an item of another list', () => {
      const { id, items } = seedList('Courses', ['Du lait']);
      const other = seedList('Bricolage', ['Perceuse']);
      expect(
        refusal(() => db.lists.setItemChecked(id, '00000000-0000-4000-8000-0000000000ff', true)),
      ).toBe('item_not_found');
      // The item of the other list, asked from this one, is unknown to it.
      expect(refusal(() => db.lists.setItemChecked(id, nth(other.items, 0).id, true))).toBe(
        'item_not_found',
      );
      expect(
        refusal(() =>
          db.lists.setItemChecked('00000000-0000-4000-8000-0000000000ff', nth(items, 0).id, true),
        ),
      ).toBe('list_not_found');
    });
  });

  describe('items rewritten and removed', () => {
    it('changes the text of an item, its place and its state kept', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain']);
      db.lists.setItemChecked(id, nth(items, 1).id, true);
      const changed = db.lists.setItemText(id, nth(items, 0).id, '  Lait  demi-écrémé ');
      expect(changed.text).toBe('Lait demi-écrémé');
      expect(changed.checked).toBe(false);
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual([
        'Lait demi-écrémé',
        'Pain',
      ]);
      // The same for a checked item: still checked, still first among the checked.
      const changedChecked = db.lists.setItemText(id, nth(items, 1).id, 'Pain complet');
      expect(changedChecked.checked).toBe(true);
      expect(changedChecked.checkedAt).not.toBeNull();
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual([
        'Lait demi-écrémé',
        'Pain complet',
      ]);
    });

    it('refuses an invalid text, and keeps the old one', () => {
      const { id, items } = seedList('Courses', ['Du lait']);
      expect(refusal(() => db.lists.setItemText(id, nth(items, 0).id, ' '))).toBe('invalid_text');
      expect(db.lists.get(id)?.items[0]?.text).toBe('Du lait');
    });

    it('refuses a change of the text of an unknown item', () => {
      const { id } = seedList('Courses', ['Du lait']);
      expect(
        refusal(() => db.lists.setItemText(id, '00000000-0000-4000-8000-0000000000ff', 'X')),
      ).toBe('item_not_found');
    });

    it('removes an item, and says when there was none', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain']);
      expect(db.lists.removeItem(id, nth(items, 0).id)).toBe(true);
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual(['Pain']);
      expect(db.lists.removeItem(id, nth(items, 0).id)).toBe(false);
      expect(db.lists.removeItem(id, '00000000-0000-4000-8000-0000000000ff')).toBe(false);
    });

    it('empties the checked ones, the to-do untouched', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain', 'Beurre']);
      db.lists.setItemChecked(id, nth(items, 0).id, true);
      db.lists.setItemChecked(id, nth(items, 1).id, true);
      expect(db.lists.clearChecked(id)).toBe(2);
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual(['Beurre']);
      expect(db.lists.clearChecked(id)).toBe(0);
    });

    it('refuses to empty the checked ones of an unknown list', () => {
      expect(refusal(() => db.lists.clearChecked('00000000-0000-4000-8000-0000000000ff'))).toBe(
        'list_not_found',
      );
    });
  });

  describe('the aisles of the items (#598)', () => {
    it('adds items without an aisle, or each with its own', () => {
      const { id } = seedList('Courses');
      const added = db.lists.addItems(id, [
        'Du lait',
        { text: 'Crème', aisle: 'dairy' },
        { text: 'Dentifrice', aisle: null },
      ]);
      expect(added.map(({ text, aisle }) => [text, aisle])).toEqual([
        ['Du lait', null],
        ['Crème', 'dairy'],
        ['Dentifrice', null],
      ]);
      expect(db.lists.get(id)?.items.map((item) => item.aisle)).toEqual([null, 'dairy', null]);
    });

    it('gives an aisle to an item still to do met again without one, never changes its own', () => {
      const { id } = seedList('Courses');
      db.lists.addItems(id, ['Du lait', { text: 'Pain', aisle: 'bakery' }]);
      const again = db.lists.addItems(id, [
        { text: 'du lait', aisle: 'dairy' },
        { text: 'pain', aisle: 'grocery' },
      ]);
      expect(again.map(({ text, aisle }) => [text, aisle])).toEqual([
        ['Du lait', 'dairy'],
        ['Pain', 'bakery'],
      ]);
    });

    it('changes the aisle of an item, or takes it away, its text, place and state kept', () => {
      const { id, items } = seedList('Courses', ['Du lait', 'Pain']);
      const lait = nth(items, 0);
      const changed = db.lists.setItemAisle(id, lait.id, 'dairy');
      expect(changed).toEqual({ ...lait, aisle: 'dairy' });
      expect(db.lists.setItemAisle(id, lait.id, null)).toEqual({ ...lait, aisle: null });
      expect(db.lists.get(id)?.items.map((item) => item.text)).toEqual(['Du lait', 'Pain']);
    });

    it('refuses an unknown aisle, an unknown item or list', () => {
      const { id, items } = seedList('Courses', ['Du lait']);
      const lait = nth(items, 0);
      expect(refusal(() => db.lists.setItemAisle(id, lait.id, 'rayon' as never))).toBe(
        'invalid_aisle',
      );
      expect(
        refusal(() => db.lists.addItems(id, [{ text: 'Pain', aisle: 'rayon' as never }])),
      ).toBe('invalid_aisle');
      expect(
        refusal(() => db.lists.setItemAisle(id, '00000000-0000-4000-8000-0000000000ff', 'dairy')),
      ).toBe('item_not_found');
      expect(
        refusal(() => db.lists.setItemAisle('00000000-0000-4000-8000-0000000000ff', lait.id, null)),
      ).toBe('list_not_found');
    });
  });

  describe('a list found by its name', () => {
    /** The name of the one list found, or `undefined`. */
    function nameOf(found: ReturnType<typeof listByName>): string | undefined {
      return 'list' in found ? found.list.name : undefined;
    }

    it('finds the list of the exact name, whatever its case or accents', () => {
      db.lists.create('Épicerie');
      expect(nameOf(listByName(db.lists, 'epicerie'))).toBe('Épicerie');
    });

    it('drops a leading article or possessive once nothing matches exactly', () => {
      db.lists.create('Courses');
      expect(nameOf(listByName(db.lists, 'les courses'))).toBe('Courses');
      expect(listByName(db.lists, "l'épicerie")).toEqual({ matches: [] });
    });

    it('gives every list a name without its article may mean, without choosing', () => {
      db.lists.create('Courses');
      db.lists.create('Les courses');
      const found = listByName(db.lists, 'mes courses');
      expect('matches' in found && found.matches.map(({ name }) => name).sort()).toEqual([
        'Courses',
        'Les courses',
      ]);
      // Its exact name aims at one.
      expect(nameOf(listByName(db.lists, 'Les courses'))).toBe('Les courses');
    });
  });

  describe('a list read', () => {
    it('says when there is none', () => {
      expect(db.lists.get('00000000-0000-4000-8000-0000000000ff')).toBeUndefined();
    });

    it('reads an empty list: the list, and no item', () => {
      const list = db.lists.create('Courses');
      expect(db.lists.get(list.id)).toEqual({ list, items: [] });
    });
  });

  describe('erased content, while the server runs', () => {
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-lists-'));
    });
    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    /** Whether the database file or its write-ahead log holds `marker`, read with the base open. */
    function stored(file: string, marker: string): boolean {
      return [file, `${file}-wal`]
        .filter((candidate) => fs.existsSync(candidate))
        .some((candidate) => fs.readFileSync(candidate).includes(Buffer.from(marker)));
    }

    it('leaves no trace of a removed list, nor of a removed item', () => {
      const file = path.join(dir, 'secure.sqlite');
      const listDb = createDb(file, { migrationsFolder });
      const marker = 'Élément effacé zqxjkv';
      const list = listDb.lists.create('Courses');
      listDb.lists.addItems(list.id, [marker]);
      expect(stored(file, marker)).toBe(true);
      listDb.lists.removeItem(list.id, listDb.lists.get(list.id)?.items[0]?.id ?? '');
      expect(stored(file, marker)).toBe(false);
      listDb.lists.addItems(list.id, [marker]);
      listDb.lists.remove(list.id);
      expect(stored(file, marker)).toBe(false);
      listDb.close();
    });

    it('leaves no trace of a rewritten item, a renamed list and the emptied checked ones', () => {
      const file = path.join(dir, 'secure.sqlite');
      const listDb = createDb(file, { migrationsFolder });
      const list = listDb.lists.create('Courses');
      const [rewritten, checked] = listDb.lists.addItems(list.id, [
        'Ancien texte zqxjkv',
        'À cocher zqxjkv',
      ]);
      if (rewritten === undefined || checked === undefined) throw new Error('No item.');
      listDb.lists.setItemText(list.id, rewritten.id, 'Nouveau texte');
      expect(stored(file, 'Ancien texte zqxjkv')).toBe(false);
      listDb.lists.setItemChecked(list.id, checked.id, true);
      listDb.lists.clearChecked(list.id);
      expect(stored(file, 'À cocher zqxjkv')).toBe(false);
      listDb.lists.rename(list.id, 'Épicerie zqxjkv');
      expect(stored(file, 'Courses')).toBe(false);
      listDb.close();
    });
  });
});
