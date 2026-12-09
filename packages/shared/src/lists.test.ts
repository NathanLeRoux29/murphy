import { describe, expect, it } from 'vitest';
import {
  MAX_LIST_ITEMS_PER_LIST,
  cleanListText,
  listModelResultSchema,
  listNameRequestSchema,
  listDetailResponseSchema,
  listItemCheckedRequestSchema,
  listItemSchema,
  listItemTextRequestSchema,
  listItemTextSchema,
  listItemsAddRequestSchema,
  listItemsAddResponseSchema,
  listNameKey,
  listToolResultSchema,
  listNameSchema,
  listsListResponseSchema,
  listSummarySchema,
} from './lists';

const LIST_ID = '00000000-0000-4000-8000-000000000001';
const ITEM_ID = '00000000-0000-4000-8000-000000000002';
const DATE = '2026-12-09T10:00:00.000Z';

describe('cleanListText', () => {
  it('trims and collapses the spaces', () => {
    expect(cleanListText('  Du   lait  ')).toBe('Du lait');
  });

  it('turns line breaks and controls into spaces', () => {
    expect(cleanListText('du\nlait\r\net\rdu beurre')).toBe('du lait et du beurre');
    expect(cleanListText('du\u0007lait')).toBe('du lait');
  });

  it('removes the hidden characters, the blank fillers standing for a space', () => {
    expect(cleanListText('du\u200Blait')).toBe('dulait');
    expect(cleanListText('du\u2800lait')).toBe('du lait');
  });

  it('keeps the zero-width joiners and the emoji selector', () => {
    expect(cleanListText('\u2764\uFE0F')).toBe('\u2764\uFE0F');
    expect(cleanListText('\u{1F468}\u200D\u{1F469}')).toBe('\u{1F468}\u200D\u{1F469}');
  });

  it('composes to NFC before counting: a decomposed name of 25 É fits', () => {
    const decomposed = 'É'.normalize('NFD').repeat(25);
    expect(decomposed).toHaveLength(50);
    expect(listNameSchema.parse(decomposed)).toBe('É'.repeat(25));
  });

  it('composes once the hidden characters are gone, even one between a letter and its accent', () => {
    expect(cleanListText('Cafe\u200B\u0301')).toBe('Caf\u00E9');
  });

  it('does not cut: the caller refuses beyond the limit', () => {
    expect(cleanListText(`  ${'x'.repeat(41)}  `)).toBe('x'.repeat(41));
  });
});

describe('listNameSchema', () => {
  it('keeps the case and the accents of the name, cleaned', () => {
    expect(listNameSchema.parse('  Épicerie du  coin ')).toBe('Épicerie du coin');
  });

  it('takes a name of exactly 40 characters after cleaning', () => {
    const name = 'x'.repeat(40);
    expect(listNameSchema.parse(` ${name} `)).toBe(name);
  });

  it.each([
    ['empty', ''],
    ['made of spaces', '   '],
    ['made of hidden characters', '\u200B\u200B'],
    ['too long', 'x'.repeat(41)],
    ['too long once cleaned', `  ${'x'.repeat(41)}  `],
    ['not a string', 42],
  ])('refuses a %s name', (_label, name) => {
    expect(listNameSchema.safeParse(name).success).toBe(false);
  });
});

describe('listItemTextSchema', () => {
  it('keeps a text of exactly 120 characters after cleaning', () => {
    const text = 'y'.repeat(120);
    expect(listItemTextSchema.parse(text)).toBe(text);
  });

  it.each([
    ['empty', ''],
    ['made of spaces', ' \u200B '],
    ['too long', 'y'.repeat(121)],
    ['not a string', null],
  ])('refuses a %s text', (_label, text) => {
    expect(listItemTextSchema.safeParse(text).success).toBe(false);
  });
});

describe('listNameKey', () => {
  it('ignores the case', () => {
    expect(listNameKey('Courses')).toBe(listNameKey('COURSES'));
    expect(listNameKey('Courses')).toBe('courses');
  });

  it('ignores the accents, removed by NFD', () => {
    expect(listNameKey('Épicerie')).toBe(listNameKey('epicerie'));
    expect(listNameKey('À faire')).toBe('a faire');
  });

  it('collapses the spaces, on a name already cleaned', () => {
    expect(listNameKey('  Des  idées  ')).toBe('des idees');
  });
});

describe('the schemas of the routes', () => {
  const list = {
    id: LIST_ID,
    name: 'Courses',
    createdAt: DATE,
    updatedAt: DATE,
  };
  const item = {
    id: ITEM_ID,
    listId: LIST_ID,
    text: 'Du lait',
    checked: false,
    checkedAt: null,
  };

  it('reads a list summary, with its counts of items still to do and in total', () => {
    const summary = { ...list, todoCount: 2, itemCount: 5 };
    expect(listSummarySchema.parse(summary)).toEqual(summary);
    expect(listSummarySchema.safeParse({ ...summary, todoCount: -1 }).success).toBe(false);
    expect(listSummarySchema.safeParse({ ...summary, itemCount: -1 }).success).toBe(false);
    expect(listSummarySchema.safeParse({ ...list, todoCount: 2 }).success).toBe(false);
    expect(listSummarySchema.safeParse(list).success).toBe(false);
  });

  it('reads an item, its checked date null while it is still to do', () => {
    expect(listItemSchema.parse(item)).toEqual(item);
    expect(listItemSchema.parse({ ...item, checked: true, checkedAt: DATE })).toEqual({
      ...item,
      checked: true,
      checkedAt: DATE,
    });
    expect(listItemSchema.safeParse({ ...item, checked: true }).success).toBe(false);
    expect(listItemSchema.safeParse({ ...item, checkedAt: 'demain' }).success).toBe(false);
  });

  it('reads the detail of a list: the list, then its items in order', () => {
    expect(listDetailResponseSchema.parse({ list, items: [item] })).toEqual({
      list,
      items: [item],
    });
    expect(listDetailResponseSchema.safeParse({ list }).success).toBe(false);
  });

  it('reads the answer of the listing of the lists', () => {
    expect(
      listsListResponseSchema.parse({ lists: [{ ...list, todoCount: 0, itemCount: 0 }] }),
    ).toEqual({ lists: [{ ...list, todoCount: 0, itemCount: 0 }] });
  });

  it('reads the body of a creation or a rename', () => {
    expect(listNameRequestSchema.parse({ name: ' Courses ' })).toEqual({ name: 'Courses' });
    expect(listNameRequestSchema.safeParse({}).success).toBe(false);
    expect(listNameRequestSchema.safeParse({ name: '' }).success).toBe(false);
  });

  it('reads the body of an addition of items: one text at least', () => {
    expect(listItemsAddRequestSchema.parse({ items: [' Du lait ', '6 œufs'] })).toEqual({
      items: ['Du lait', '6 œufs'],
    });
    expect(listItemsAddRequestSchema.safeParse({ items: [] }).success).toBe(false);
    expect(listItemsAddRequestSchema.safeParse({ items: [''] }).success).toBe(false);
    expect(listItemsAddRequestSchema.safeParse({ items: 'lait' }).success).toBe(false);
    expect(listItemsAddRequestSchema.safeParse({}).success).toBe(false);
  });

  it('refuses an addition of more texts than the ceiling of a list', () => {
    const beyond = Array.from({ length: MAX_LIST_ITEMS_PER_LIST + 1 }, () => 'x');
    expect(listItemsAddRequestSchema.safeParse({ items: beyond }).success).toBe(false);
    const at = Array.from({ length: MAX_LIST_ITEMS_PER_LIST }, () => 'x');
    expect(listItemsAddRequestSchema.safeParse({ items: at }).success).toBe(true);
  });

  it('reads the body of a text change and of a check', () => {
    expect(listItemTextRequestSchema.parse({ text: ' 6 œufs ' })).toEqual({ text: '6 œufs' });
    expect(listItemTextRequestSchema.safeParse({}).success).toBe(false);
    expect(listItemCheckedRequestSchema.parse({ checked: true })).toEqual({ checked: true });
    expect(listItemCheckedRequestSchema.safeParse({ checked: 'oui' }).success).toBe(false);
  });

  it('reads the answer of an addition of items', () => {
    expect(listItemsAddResponseSchema.parse({ items: [item] })).toEqual({ items: [item] });
    expect(listItemsAddResponseSchema.safeParse({ items: [] }).success).toBe(false);
  });
});

describe('listModelResultSchema', () => {
  // What the model gets: every action, its names and texts under untrusted keys.
  const aimed = { id: LIST_ID, untrustedName: 'Courses' };
  const touched = { id: ITEM_ID, untrustedText: 'Du lait', checked: false };

  it('reads the result of a listing, with the counts of each list', () => {
    const result = {
      action: 'listed',
      lists: [{ ...aimed, todoCount: 2, itemCount: 5 }],
    };
    expect(listModelResultSchema.parse(result)).toEqual(result);
    expect(listModelResultSchema.parse({ action: 'listed', lists: [] })).toEqual({
      action: 'listed',
      lists: [],
    });
    expect(listModelResultSchema.safeParse({ action: 'listed' }).success).toBe(false);
    expect(
      listModelResultSchema.safeParse({ action: 'listed', lists: [{ ...aimed, todoCount: 2 }] })
        .success,
    ).toBe(false);
  });

  it('reads the result of a reading: the list and its items', () => {
    const result = { action: 'read', list: aimed, items: [touched] };
    expect(listModelResultSchema.parse(result)).toEqual(result);
    expect(listModelResultSchema.parse({ action: 'read', list: aimed, items: [] })).toEqual({
      action: 'read',
      list: aimed,
      items: [],
    });
    expect(listModelResultSchema.safeParse({ action: 'read', list: aimed }).success).toBe(false);
  });

  it('reads the result of a creation or a rename: the list aimed at', () => {
    for (const action of ['created', 'renamed'] as const) {
      expect(listModelResultSchema.parse({ action, list: aimed })).toEqual({ action, list: aimed });
      expect(listModelResultSchema.safeParse({ action }).success).toBe(false);
      expect(listModelResultSchema.safeParse({ action, items: [touched] }).success).toBe(false);
    }
  });

  it('reads the result of an addition, a check, an uncheck or a removal: the items touched', () => {
    for (const action of ['added', 'checked', 'unchecked', 'removed_item'] as const) {
      const result = { action, list: aimed, items: [touched] };
      expect(listModelResultSchema.parse(result)).toEqual(result);
      expect(listModelResultSchema.safeParse({ action, list: aimed }).success).toBe(false);
      expect(listModelResultSchema.safeParse({ action, list: aimed, items: [] }).success).toBe(
        false,
      );
    }
  });

  it('takes an item of a card without its state, gone with the action', () => {
    const result = {
      action: 'removed_item',
      list: aimed,
      items: [{ id: ITEM_ID, untrustedText: 'Du lait' }],
    };
    expect(listModelResultSchema.parse(result)).toEqual(result);
  });

  it('refuses an unknown action, and a name or a text beyond their limits', () => {
    expect(listModelResultSchema.safeParse({ action: 'deleted', list: aimed }).success).toBe(false);
    expect(
      listModelResultSchema.safeParse({
        action: 'created',
        list: { id: LIST_ID, untrustedName: ' '.repeat(41) },
      }).success,
    ).toBe(false);
    expect(
      listModelResultSchema.safeParse({
        action: 'added',
        list: aimed,
        items: [{ id: ITEM_ID, untrustedText: 'x'.repeat(121) }],
      }).success,
    ).toBe(false);
  });

  it('round-trips through JSON, as the stream and the saved bubbles carry it', () => {
    const result = { action: 'added', list: aimed, items: [touched] } as const;
    expect(listModelResultSchema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });
});

describe('listToolResultSchema', () => {
  // The card the app shows: plain name and text, like the routes, and only actions.
  const aimed = { id: LIST_ID, name: 'Courses' };
  const touched = { id: ITEM_ID, text: 'Du lait', checked: false };

  it('reads the card of a creation or a rename: the list aimed at', () => {
    for (const action of ['created', 'renamed'] as const) {
      expect(listToolResultSchema.parse({ action, list: aimed })).toEqual({ action, list: aimed });
      expect(listToolResultSchema.safeParse({ action }).success).toBe(false);
      expect(listToolResultSchema.safeParse({ action, items: [touched] }).success).toBe(false);
    }
  });

  it('reads the card of an addition, a check, an uncheck or a removal: the items touched', () => {
    for (const action of ['added', 'checked', 'unchecked', 'removed_item'] as const) {
      const result = { action, list: aimed, items: [touched] };
      expect(listToolResultSchema.parse(result)).toEqual(result);
      expect(listToolResultSchema.safeParse({ action, list: aimed }).success).toBe(false);
      expect(listToolResultSchema.safeParse({ action, list: aimed, items: [] }).success).toBe(
        false,
      );
    }
  });

  it('takes an item of a card without its state, gone with the action', () => {
    const result = {
      action: 'removed_item',
      list: aimed,
      items: [{ id: ITEM_ID, text: 'Du lait' }],
    };
    expect(listToolResultSchema.parse(result)).toEqual(result);
  });

  it('carries no card for a listing nor a reading: the maquette shows only actions', () => {
    expect(listToolResultSchema.safeParse({ action: 'listed', lists: [] }).success).toBe(false);
    expect(
      listToolResultSchema.safeParse({ action: 'read', list: aimed, items: [touched] }).success,
    ).toBe(false);
  });

  it('refuses an unknown action, and a name or a text beyond their limits', () => {
    expect(listToolResultSchema.safeParse({ action: 'deleted', list: aimed }).success).toBe(false);
    expect(
      listToolResultSchema.safeParse({
        action: 'created',
        list: { id: LIST_ID, name: ' '.repeat(41) },
      }).success,
    ).toBe(false);
    expect(
      listToolResultSchema.safeParse({
        action: 'added',
        list: aimed,
        items: [{ id: ITEM_ID, text: 'x'.repeat(121) }],
      }).success,
    ).toBe(false);
  });

  it('round-trips through JSON, as the stream and the saved bubbles carry it', () => {
    const result = { action: 'added', list: aimed, items: [touched] } as const;
    expect(listToolResultSchema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });
});
