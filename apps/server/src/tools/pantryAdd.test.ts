import { MAX_PANTRY_CARD_LINES, pantryActionCardSchema } from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import { PANTRY_FULL_FOR_MODEL, PANTRY_STAPLE } from './pantry.js';
import {
  createPantryAddTool,
  PANTRY_ADD_TOOL_NAME,
  PANTRY_ADD_TWICE,
  PANTRY_ADD_INVALID,
} from './pantryAdd.js';
import { ACTION_PROPOSED, ProposalRefusal, proposeAction } from './proposeAction.js';
import {
  createToolRegistry,
  toSdkTools,
  type ToolContext,
  type ToolDefinition,
} from './registry.js';

const NO_OPTIONS = {} as never;
const ACTION_ID = '6f1c2b8e-4d3a-4f5b-9c7e-1a2b3c4d5e6f';
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';
const NOW = Date.UTC(2026, 11, 30, 12);

/** What Murphy read on a photo of a receipt. */
const RECEIPT = {
  items: [
    { name: 'Lait demi-écrémé', quantity: 2, unit: 'litres', place: 'fridge', food: true },
    { name: 'Riz basmati', quantity: 1, unit: 'kg', place: 'pantry', food: true },
    { name: 'Épinards hachés surgelés', quantity: 1, unit: 'kg' },
    { name: 'Sac cabas', food: false },
  ],
};

describe('pantry_add', () => {
  let db: Db;
  let conversationId: string;
  let messageId: string;
  let tool: ToolDefinition;

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder, now: () => NOW });
    conversationId = db.conversations.create().id;
    db.messages.append({
      conversationId,
      role: 'user',
      content: 'mets ça dans le placard',
      status: 'complete',
    });
    messageId = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    }).id;
    tool = createPantryAddTool();
  });

  afterEach(() => {
    db.close();
  });

  function replyContext(): ToolContext {
    return toolContext({
      db,
      conversationId,
      actions: {
        messageId,
        proposed: () => undefined,
        client: {},
        previousTools: [],
        toolsUsed: () => [],
      },
    });
  }

  function call(input: unknown): Promise<{ ok: boolean; value?: unknown; error?: string }> {
    const sdk = toSdkTools([tool], replyContext());
    return Promise.resolve(sdk[PANTRY_ADD_TOOL_NAME]?.execute?.(input, NO_OPTIONS)) as Promise<{
      ok: boolean;
      value?: unknown;
      error?: string;
    }>;
  }

  function action() {
    return db.actions.byMessage(conversationId).get(messageId)?.at(-1);
  }

  /** The saved arguments of the action, the server's with them, as a confirmation reads them. */
  function savedArgs(): Record<string, unknown> {
    return db.actions.get(action()?.id ?? '')?.args ?? {};
  }

  function run(args: unknown) {
    return tool.execute(
      tool.parameters.parse(args),
      toolContext({ db, conversationId, actionId: ACTION_ID }),
    );
  }

  /** The card of the arguments, as an edit of the owner builds it again: the action's own. */
  async function proposal(args: unknown) {
    return tool.proposal?.(tool.parameters.parse(args), {
      ...replyContext(),
      actionId: action()?.id ?? MISSING_ID,
    });
  }

  it('is a write tool without bubble, which the registry accepts', () => {
    expect(PANTRY_ADD_TOOL_NAME).toBe('pantry_add');
    expect(tool.kind).toBe('write');
    expect(tool.labels).toEqual([]);
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('never lets the model give what the server froze nor what the owner unchecks', async () => {
    const schema = (await asSchema(
      toSdkTools([tool], toolContext())[PANTRY_ADD_TOOL_NAME]?.inputSchema,
    ).jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(['items']);
  });

  describe('the card', () => {
    it('shows one line per product, the place guessed, what is not food unchecked, what joins a product there', async () => {
      db.pantry.add({
        name: 'Riz basmati',
        quantity: 1,
        unit: 'kg',
        place: 'pantry',
        expiresOn: null,
      });
      expect(await call(RECEIPT)).toEqual({ ok: true, value: ACTION_PROPOSED });
      const card = action()?.proposal;
      expect(card?.title).toBe('Ajouter 4 produits au placard ?');
      expect(card?.pantry).toEqual({
        kind: 'add',
        lines: [
          {
            name: 'Lait demi-écrémé',
            quantity: 2,
            unit: 'l',
            place: 'fridge',
            food: true,
            checked: true,
            merge: null,
          },
          {
            name: 'Riz basmati',
            quantity: 1,
            unit: 'kg',
            place: 'pantry',
            food: true,
            checked: true,
            merge: { before: { quantity: 1, unit: 'kg' }, after: { quantity: 2, unit: 'kg' } },
          },
          {
            name: 'Épinards hachés surgelés',
            quantity: 1,
            unit: 'kg',
            place: 'freezer',
            food: true,
            checked: true,
            merge: null,
          },
          {
            name: 'Sac cabas',
            quantity: null,
            unit: null,
            place: 'pantry',
            food: false,
            checked: false,
            merge: null,
          },
        ],
      });
      expect(pantryActionCardSchema.parse(card?.pantry)).toEqual(card?.pantry);
      expect(card?.detail).toContain('Lait demi-écrémé, 2 l (frigo)');
      expect(card?.detail).toContain('Riz basmati, 1 kg (placard, déjà 1 kg → 2 kg)');
      expect(card?.detail).toContain('Sac cabas (placard, pas un aliment, décochée)');
      expect(action()?.args).toEqual({ ...RECEIPT, target: expect.any(Object) as unknown });
    });

    it('says one product in the singular', async () => {
      await call({ items: [{ name: 'Jambon', quantity: 4, unit: 'tranches' }] });
      expect(action()?.proposal.title).toBe('Ajouter 1 produit au placard ?');
    });

    it('checks and unchecks the lines the owner chooses, and refuses a line that is not on the card', async () => {
      await call(RECEIPT);
      const edited = await proposal({ ...savedArgs(), unchecked: [0] });
      expect(edited?.pantry?.lines.map((line) => line.checked)).toEqual([false, true, true, true]);
      expect(edited?.detail).toContain('Lait demi-écrémé, 2 l (frigo, décochée)');
      const all = await proposal({ ...savedArgs(), unchecked: [] });
      expect(all?.pantry?.lines.every((line) => line.checked)).toBe(true);
      await expect(proposal({ ...savedArgs(), unchecked: [4] })).rejects.toBeInstanceOf(
        ProposalRefusal,
      );
    });

    it('never takes unchecked lines from the model', async () => {
      const asked = { ...RECEIPT, unchecked: [0] };
      expect(await proposeAction(tool, asked, replyContext())).toMatchObject({ ok: false });
      expect(action()).toBeUndefined();
    });

    it('refuses an edit that changes anything but the lines unchecked', async () => {
      await call(RECEIPT);
      const [first, ...others] = RECEIPT.items;
      for (const items of [[{ ...first, quantity: 3 }, ...others], others, [...others, first]]) {
        await expect(proposal({ ...savedArgs(), items })).rejects.toBeInstanceOf(ProposalRefusal);
      }
    });

    it('refuses a staple, a product named twice at one place, a unit without quantity, too many lines', async () => {
      expect(
        await call({ items: [{ name: 'Lait' }, { name: 'Farine', quantity: 1, unit: 'kg' }] }),
      ).toEqual({
        ok: false,
        error: PANTRY_STAPLE,
      });
      expect(
        await call({
          items: [
            { name: 'Lait', quantity: 1, unit: 'l', place: 'fridge' },
            { name: 'lait', quantity: 50, unit: 'cl', place: 'fridge' },
          ],
        }),
      ).toEqual({ ok: false, error: PANTRY_ADD_TWICE });
      expect(await call({ items: [{ name: 'Lait', unit: 'l' }] })).toMatchObject({ ok: false });
      expect(await call({ items: [{ name: ' ' }] })).toEqual({
        ok: false,
        error: PANTRY_ADD_INVALID,
      });
      const many = Array.from({ length: MAX_PANTRY_CARD_LINES + 1 }, (_, index) => ({
        name: `Produit ${String(index)}`,
      }));
      expect(await call({ items: many })).toMatchObject({ ok: false });
      expect(action()).toBeUndefined();
      // The same name with units that do not go together makes two lines.
      expect(
        await call({
          items: [
            { name: 'Persil', quantity: 1, unit: 'botte', place: 'fridge' },
            { name: 'Persil', quantity: 20, unit: 'g', place: 'fridge' },
          ],
        }),
      ).toEqual({ ok: true, value: ACTION_PROPOSED });
    });

    it('refuses a card whose new lines a full stock would not take', async () => {
      for (let index = 0; index < 499; index++) {
        db.pantry.add({
          name: `Produit ${String(index)}`,
          quantity: 1,
          unit: null,
          place: 'pantry',
          expiresOn: null,
        });
      }
      expect(await call({ items: [{ name: 'Lait' }, { name: 'Beurre' }] })).toEqual({
        ok: false,
        error: PANTRY_FULL_FOR_MODEL,
      });
      // Joining a product already there takes no room.
      expect(
        await call({
          items: [{ name: 'Lait' }, { name: 'Produit 3', quantity: 2, place: 'pantry' }],
        }),
      ).toEqual({
        ok: true,
        value: ACTION_PROPOSED,
      });
    });
  });

  describe('the confirmation', () => {
    it('adds the checked lines in one go, joining the products there', async () => {
      const rice = db.pantry.add({
        name: 'Riz basmati',
        quantity: 1,
        unit: 'kg',
        place: 'pantry',
        expiresOn: null,
      }).item;
      await call(RECEIPT);
      const result = await run(savedArgs());
      expect(result).toEqual({
        ok: true,
        value: { label: '3 produits ajoutés au placard, dont 1 additionné à un produit déjà là' },
      });
      expect(db.pantry.get(rice.id)?.quantity).toBe(2);
      expect(db.pantry.list().map((item) => item.name)).toEqual([
        'Lait demi-écrémé',
        'Épinards hachés surgelés',
        'Riz basmati',
      ]);
    });

    it('leaves out what the owner unchecked, and adds a line not food once checked', async () => {
      await call(RECEIPT);
      expect(await run({ ...savedArgs(), unchecked: [0, 1, 2] })).toEqual({
        ok: true,
        value: { label: '1 produit ajouté au placard' },
      });
      expect(db.pantry.list().map((item) => item.name)).toEqual(['Sac cabas']);
    });

    it('writes nothing when nothing is checked, or when the stock is full by then', async () => {
      await call(RECEIPT);
      expect(await run({ ...savedArgs(), unchecked: [0, 1, 2, 3] })).toMatchObject({ ok: false });
      for (let index = 0; index < 499; index++) {
        db.pantry.add({
          name: `Produit ${String(index)}`,
          quantity: 1,
          unit: null,
          place: 'pantry',
          expiresOn: null,
        });
      }
      expect(await run(savedArgs())).toEqual({ ok: false, error: PANTRY_FULL_FOR_MODEL });
      expect(db.pantry.count()).toBe(499);
    });
  });
});
