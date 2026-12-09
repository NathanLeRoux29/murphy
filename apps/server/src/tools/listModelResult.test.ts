import { describe, expect, it } from 'vitest';

import { listModelResultSchema } from './listModelResult.js';

const LIST_ID = '00000000-0000-4000-8000-000000000001';
const ITEM_ID = '00000000-0000-4000-8000-000000000002';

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
