import { describe, expect, it } from 'vitest';
import { actionProposalSchema, actionSchema } from './actions';
import { activityEntrySchema } from './api';
import { MAX_PANTRY_NAME_LENGTH } from './pantry';
import {
  MAX_PANTRY_CARD_LINES,
  MAX_PANTRY_DIRECT_ITEMS,
  pantryActionCardSchema,
  pantryToolResultSchema,
} from './pantryCards';
import { streamEventSchema } from './streamEvents';

const ID = '00000000-0000-4000-8000-000000000001';

const milk = {
  name: 'Lait',
  quantity: 1,
  unit: 'l',
  place: 'fridge',
  expiresOn: null,
};

const zucchini = {
  name: 'Courgettes',
  quantity: 4,
  unit: null,
  place: 'fridge',
  expiresOn: null,
};

const changed = {
  action: 'changed',
  items: [
    { id: ID, before: milk, after: null },
    { id: ID, before: zucchini, after: { ...zucchini, quantity: 2, expiresOn: '2026-12-31' } },
  ],
};

const rice = {
  name: 'Riz basmati',
  quantity: 1,
  unit: 'kg',
  place: 'pantry',
  food: true,
  checked: true,
  merge: { before: { quantity: 1, unit: 'kg' }, after: { quantity: 2, unit: 'kg' } },
};

const bag = {
  name: 'Sac cabas',
  quantity: null,
  unit: null,
  place: 'pantry',
  food: false,
  checked: false,
  merge: null,
};

const addCard = { kind: 'add', lines: [rice, bag] };

describe('pantryToolResultSchema', () => {
  it('reads the products Murphy changed directly, each with before and after', () => {
    expect(pantryToolResultSchema.parse(changed)).toEqual(changed);
    const added = { action: 'changed', items: [{ id: ID, before: null, after: milk }] };
    expect(pantryToolResultSchema.parse(added)).toEqual(added);
  });

  it('refuses a change without before nor after, an empty one, or too many products', () => {
    for (const items of [
      [{ id: ID, before: null, after: null }],
      [],
      Array.from({ length: MAX_PANTRY_DIRECT_ITEMS + 1 }, () => ({
        id: ID,
        before: null,
        after: milk,
      })),
    ]) {
      expect(pantryToolResultSchema.safeParse({ action: 'changed', items }).success).toBe(false);
    }
  });

  it('refuses a product with a unit but no quantity, a place it does not know, a long name', () => {
    for (const after of [
      { ...milk, quantity: null },
      { ...milk, place: 'cellar' },
      { ...milk, name: 'a'.repeat(MAX_PANTRY_NAME_LENGTH + 1) },
    ]) {
      expect(
        pantryToolResultSchema.safeParse({
          action: 'changed',
          items: [{ id: ID, before: null, after }],
        }).success,
      ).toBe(false);
    }
  });

  it('rides a bubble and its event, read as none when it is damaged', () => {
    expect(
      activityEntrySchema.parse({ tool: 'pantry', label: 'a fait', state: 'done', pantry: changed })
        .pantry,
    ).toEqual(changed);
    expect(
      activityEntrySchema.parse({
        tool: 'pantry',
        label: 'a fait',
        state: 'done',
        pantry: { action: 'changed' },
      }).pantry,
    ).toBeUndefined();
    const event = streamEventSchema.parse({
      type: 'tool-result',
      toolCallId: ID,
      tool: 'pantry',
      label: 'a fait',
      state: 'done',
      pantry: changed,
    });
    expect(event.type === 'tool-result' && event.pantry).toEqual(changed);
  });
});

describe('pantryActionCardSchema', () => {
  it('reads the card « Ajouter au placard »: its lines, checked or not, and what joins a product there', () => {
    expect(pantryActionCardSchema.parse(addCard)).toEqual(addCard);
  });

  it('refuses a card without a line, beyond its bound, or a line with a unit but no quantity', () => {
    expect(pantryActionCardSchema.safeParse({ ...addCard, lines: [] }).success).toBe(false);
    expect(
      pantryActionCardSchema.safeParse({
        ...addCard,
        lines: Array.from({ length: MAX_PANTRY_CARD_LINES + 1 }, () => rice),
      }).success,
    ).toBe(false);
    expect(
      pantryActionCardSchema.safeParse({ ...addCard, lines: [{ ...bag, unit: 'g' }] }).success,
    ).toBe(false);
  });

  it('rides the card of an action, and reads a damaged one as none', () => {
    const proposal = {
      title: 'Ajouter 2 produits au placard ?',
      detail: 'Riz basmati',
      pantry: addCard,
    };
    expect(actionProposalSchema.parse(proposal).pantry).toEqual(addCard);
    const read = actionSchema.parse({
      id: ID,
      tool: 'pantry_add',
      state: 'pending',
      proposal: { ...proposal, pantry: { kind: 'add' } },
      args: {},
    });
    expect(read.proposal.pantry).toBeUndefined();
    expect(read.proposal.detail).toBe('Riz basmati');
  });
});
