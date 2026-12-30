import {
  addDays,
  MAX_RECIPES,
  mealActionCardSchema,
  weekStart,
  type RecipeContent,
} from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import { localDateTime, serverTimeZone } from './date.js';
import {
  createMealsPlanTool,
  MEAL_PLAN_CHANGED,
  MEAL_PLAN_HAS_LEFTOVERS,
  MEAL_PLAN_KNOWN_TITLE,
  MEAL_PLAN_LEFTOVERS,
  MEAL_PLAN_ONE_CONTENT,
  MEAL_PLAN_OUT_OF_WEEK,
  MEAL_PLAN_RECIPE_UNKNOWN,
  MEAL_PLAN_TEXT,
  MEAL_PLAN_TEXT_SERVINGS,
  MEAL_PLAN_TWICE,
  MEALS_PLAN_TOOL_NAME,
} from './mealsPlan.js';
import { ACTION_PROPOSED, ProposalRefusal, proposeAction } from './proposeAction.js';
import { RECIPES_FULL } from './recipesSave.js';
import {
  createToolRegistry,
  toSdkTools,
  type ToolContext,
  type ToolDefinition,
} from './registry.js';

const NO_OPTIONS = {} as never;
const ACTION_ID = '6f1c2b8e-4d3a-4f5b-9c7e-1a2b3c4d5e6f';
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';

/** Wednesday 30 December 2026 at noon UTC: the same day in any time zone of a few hours. */
const NOW = Date.UTC(2026, 11, 30, 12);
const TODAY = localDateTime(new Date(NOW), serverTimeZone()).day;
const MONDAY = weekStart(TODAY);
/** Monday 4 January 2027: the week Murphy fills. */
const NEXT = addDays(MONDAY, 7);

const PESTO: RecipeContent = {
  title: 'Pâtes au pesto',
  servings: 2,
  prepMinutes: 5,
  cookMinutes: 10,
  category: 'main',
  ingredients: [{ quantity: 200, unit: 'g', name: 'pâtes', detail: null }],
  steps: [{ text: 'Cuire les pâtes.', durationSeconds: null }],
};

/** A recipe as the model writes it: its steps as texts. */
const KALE = {
  title: 'Poêlée de chou kale au chorizo',
  servings: 2,
  prepMinutes: 10,
  cookMinutes: 15,
  category: 'main',
  ingredients: [
    { quantity: 1, unit: null, name: 'chou kale' },
    { quantity: 100, unit: 'g', name: 'chorizo' },
  ],
  steps: ['Émincer le chou.', 'Faire revenir 15 min.'],
};

describe('meals_plan', () => {
  let db: Db;
  let conversationId: string;
  let messageId: string;
  let tool: ToolDefinition;
  let pesto: string;

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder, now: () => NOW });
    conversationId = db.conversations.create().id;
    db.messages.append({
      conversationId,
      role: 'user',
      content: 'prépare-moi la semaine prochaine',
      status: 'complete',
    });
    messageId = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    }).id;
    pesto = db.recipes.create(PESTO, { kind: 'manual' }).id;
    tool = createMealsPlanTool();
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
    return Promise.resolve(sdk[MEALS_PLAN_TOOL_NAME]?.execute?.(input, NO_OPTIONS)) as Promise<{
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

  /** The week Murphy proposes: read once the notebook holds the pesto. */
  const week = () => ({
    start: NEXT,
    slots: [
      { date: addDays(NEXT, 2), meal: 'dinner', newRecipe: KALE },
      { date: NEXT, meal: 'dinner', recipeId: pesto, servings: 3 },
      { date: addDays(NEXT, 1), meal: 'lunch', leftoversOf: { date: NEXT, meal: 'dinner' } },
      { date: addDays(NEXT, 1), meal: 'dinner', text: 'Resto avec Paul' },
    ],
  });

  it('is a write tool without bubble, which the registry accepts', () => {
    expect(MEALS_PLAN_TOOL_NAME).toBe('meals_plan');
    expect(tool.kind).toBe('write');
    expect(tool.labels).toEqual([]);
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('never lets the model give what the server froze nor what the owner unchecks', async () => {
    const schema = (await asSchema(
      toSdkTools([tool], toolContext())[MEALS_PLAN_TOOL_NAME]?.inputSchema,
    ).jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties).sort()).toEqual(['slots', 'start']);
  });

  describe('the card', () => {
    it('shows one checked line per slot, by day then lunch first, the new recipe whole', async () => {
      db.meals.put(addDays(NEXT, 1), 'dinner', { text: 'Pizza' });
      expect(await call(week())).toEqual({ ok: true, value: ACTION_PROPOSED });
      const card = action()?.proposal;
      expect(card?.title).toBe('Remplir la semaine du 4 janv. ?');
      expect(card?.meal).toEqual({
        kind: 'plan',
        start: NEXT,
        lines: [
          {
            date: NEXT,
            meal: 'dinner',
            checked: true,
            content: {
              kind: 'recipe',
              recipeId: pesto,
              title: 'Pâtes au pesto',
              totalMinutes: 15,
              servings: 3,
            },
            replaces: null,
          },
          {
            date: addDays(NEXT, 1),
            meal: 'lunch',
            checked: true,
            content: {
              kind: 'leftovers',
              of: { date: NEXT, meal: 'dinner' },
              title: 'Pâtes au pesto',
              servings: 2,
            },
            replaces: null,
          },
          {
            date: addDays(NEXT, 1),
            meal: 'dinner',
            checked: true,
            content: { kind: 'text', text: 'Resto avec Paul' },
            replaces: { kind: 'text', title: 'Pizza' },
          },
          {
            date: addDays(NEXT, 2),
            meal: 'dinner',
            checked: true,
            content: {
              kind: 'newRecipe',
              recipe: {
                title: 'Poêlée de chou kale au chorizo',
                servings: 2,
                prepMinutes: 10,
                cookMinutes: 15,
                category: 'main',
                ingredients: [
                  { quantity: 1, unit: null, name: 'chou kale', detail: null },
                  { quantity: 100, unit: 'g', name: 'chorizo', detail: null },
                ],
                steps: [
                  { text: 'Émincer le chou.', durationSeconds: null },
                  { text: 'Faire revenir 15 min.', durationSeconds: 900 },
                ],
              },
              servings: 2,
            },
            replaces: null,
          },
        ],
      });
      expect(mealActionCardSchema.parse(card?.meal)).toEqual(card?.meal);
      expect(card?.detail).toContain('lundi soir : « Pâtes au pesto », 3 parts');
      expect(card?.detail).toContain('mardi soir : « Resto avec Paul » (remplace « Pizza »)');
      expect(card?.detail).toContain(
        'mercredi soir : « Poêlée de chou kale au chorizo » (nouvelle)',
      );
      // Saved as the model sent it, what the server froze beside it.
      expect(action()?.args).toEqual({ ...week(), target: expect.any(Object) as unknown });
    });

    it('unchecks the lines the owner leaves out, and refuses a slot that is not on the card', async () => {
      await call(week());
      const edited = await proposal({
        ...savedArgs(),
        unchecked: [{ date: NEXT, meal: 'dinner' }],
      });
      const lines = edited?.meal?.lines ?? [];
      expect(lines.map((line) => line.checked)).toEqual([false, true, true, true]);
      expect(edited?.detail).toContain('lundi soir : « Pâtes au pesto », 3 parts (décochée)');
      await expect(
        proposal({ ...savedArgs(), unchecked: [{ date: addDays(NEXT, 5), meal: 'lunch' }] }),
      ).rejects.toBeInstanceOf(ProposalRefusal);
    });

    it('never takes unchecked slots from the model: only the owner unchecks, on the card', async () => {
      const asked = { ...week(), unchecked: [{ date: NEXT, meal: 'dinner' }] };
      expect(await proposeAction(tool, asked, replyContext())).toMatchObject({ ok: false });
      expect(action()).toBeUndefined();
    });

    it('refuses an edit that changes anything but the slots unchecked', async () => {
      await call(week());
      const [first, ...others] = week().slots;
      const changedSlots = { ...savedArgs(), slots: [{ ...first, text: 'Resto' }, ...others] };
      const fewer = { ...savedArgs(), slots: others };
      const otherStart = { ...savedArgs(), start: addDays(NEXT, 1) };
      for (const edit of [changedSlots, fewer, otherStart]) {
        await expect(proposal(edit)).rejects.toBeInstanceOf(ProposalRefusal);
      }
      // The same slots, in another order, are the same card.
      expect(
        (await proposal({ ...savedArgs(), slots: [...others, first] }))?.meal?.lines,
      ).toHaveLength(4);
    });

    it('refuses a slot out of the week or past, and the same slot twice', async () => {
      expect(
        await call({ start: NEXT, slots: [{ date: addDays(NEXT, 7), meal: 'lunch', text: 'x' }] }),
      ).toEqual({ ok: false, error: MEAL_PLAN_OUT_OF_WEEK });
      expect(
        await call({ start: MONDAY, slots: [{ date: MONDAY, meal: 'lunch', text: 'x' }] }),
      ).toEqual({ ok: false, error: MEAL_PLAN_OUT_OF_WEEK });
      expect(
        await call({
          start: NEXT,
          slots: [
            { date: NEXT, meal: 'lunch', text: 'x' },
            { date: NEXT, meal: 'lunch', text: 'y' },
          ],
        }),
      ).toEqual({ ok: false, error: MEAL_PLAN_TWICE });
      expect(action()).toBeUndefined();
    });

    it('refuses a slot without exactly one content, a text too long or with servings', async () => {
      expect(
        await call({
          start: NEXT,
          slots: [{ date: NEXT, meal: 'lunch', recipeId: pesto, text: 'x' }],
        }),
      ).toEqual({ ok: false, error: MEAL_PLAN_ONE_CONTENT });
      expect(await call({ start: NEXT, slots: [{ date: NEXT, meal: 'lunch' }] })).toEqual({
        ok: false,
        error: MEAL_PLAN_ONE_CONTENT,
      });
      expect(
        await call({ start: NEXT, slots: [{ date: NEXT, meal: 'lunch', text: 'a'.repeat(121) }] }),
      ).toEqual({ ok: false, error: MEAL_PLAN_TEXT });
      expect(
        await call({ start: NEXT, slots: [{ date: NEXT, meal: 'lunch', text: 'x', servings: 2 }] }),
      ).toEqual({ ok: false, error: MEAL_PLAN_TEXT_SERVINGS });
      expect(action()).toBeUndefined();
    });

    it('refuses an unknown recipe, and a new one whose title the notebook holds', async () => {
      expect(
        await call({ start: NEXT, slots: [{ date: NEXT, meal: 'lunch', recipeId: MISSING_ID }] }),
      ).toEqual({ ok: false, error: MEAL_PLAN_RECIPE_UNKNOWN });
      expect(
        await call({
          start: NEXT,
          slots: [{ date: NEXT, meal: 'lunch', newRecipe: { ...KALE, title: 'pâtes au PESTO' } }],
        }),
      ).toEqual({ ok: false, error: MEAL_PLAN_KNOWN_TITLE });
    });

    it('refuses leftovers of an empty slot, of leftovers, or from too far', async () => {
      const refused = { ok: false, error: MEAL_PLAN_LEFTOVERS };
      expect(
        await call({
          start: NEXT,
          slots: [{ date: NEXT, meal: 'dinner', leftoversOf: { date: NEXT, meal: 'lunch' } }],
        }),
      ).toEqual(refused);
      expect(
        await call({
          start: NEXT,
          slots: [
            { date: NEXT, meal: 'lunch', text: 'Soupe' },
            { date: addDays(NEXT, 5), meal: 'lunch', leftoversOf: { date: NEXT, meal: 'lunch' } },
          ],
        }),
      ).toEqual(refused);
      expect(
        await call({
          start: NEXT,
          slots: [
            { date: NEXT, meal: 'lunch', text: 'Soupe' },
            { date: NEXT, meal: 'dinner', leftoversOf: { date: NEXT, meal: 'lunch' } },
            { date: addDays(NEXT, 1), meal: 'lunch', leftoversOf: { date: NEXT, meal: 'dinner' } },
          ],
        }),
      ).toEqual(refused);
    });

    it('takes leftovers of a slot already filled', async () => {
      db.meals.put(addDays(NEXT, -1), 'dinner', { recipeId: pesto });
      await call({
        start: NEXT,
        slots: [
          { date: NEXT, meal: 'lunch', leftoversOf: { date: addDays(NEXT, -1), meal: 'dinner' } },
        ],
      });
      expect(action()?.proposal.meal?.lines[0]?.content).toEqual({
        kind: 'leftovers',
        of: { date: addDays(NEXT, -1), meal: 'dinner' },
        title: 'Pâtes au pesto',
        servings: 2,
      });
    });

    it('refuses to replace a meal whose leftovers are planned', async () => {
      db.meals.put(NEXT, 'dinner', { recipeId: pesto });
      db.meals.put(addDays(NEXT, 1), 'lunch', {
        leftoversOf: db.meals.slot(NEXT, 'dinner')?.id ?? '',
      });
      expect(
        await call({ start: NEXT, slots: [{ date: NEXT, meal: 'dinner', text: 'Resto' }] }),
      ).toEqual({ ok: false, error: MEAL_PLAN_HAS_LEFTOVERS });
    });

    it('refuses new recipes the notebook has no room for', async () => {
      for (let i = 1; i < MAX_RECIPES; i++) {
        db.recipes.create({ ...PESTO, title: `Recette ${String(i)}` }, { kind: 'manual' });
      }
      expect(
        await call({ start: NEXT, slots: [{ date: NEXT, meal: 'lunch', newRecipe: KALE }] }),
      ).toEqual({ ok: false, error: RECIPES_FULL });
      // A card without a new recipe still goes.
      expect(
        (await call({ start: NEXT, slots: [{ date: NEXT, meal: 'lunch', text: 'x' }] })).ok,
      ).toBe(true);
    });
  });

  describe('on confirmation', () => {
    it('keeps the new recipe in the notebook, then fills the slots, in one go', async () => {
      await call(week());
      const result = await run(savedArgs());
      expect(result).toEqual({
        ok: true,
        value: { label: '4 cases remplies, 1 recette ajoutée au carnet' },
      });
      const kale = db.recipes.list({ query: 'kale' })[0];
      expect(db.recipes.get(kale?.id ?? '')).toMatchObject({
        title: 'Poêlée de chou kale au chorizo',
        source: { kind: 'murphy' },
      });
      expect(db.meals.slot(addDays(NEXT, 2), 'dinner')?.recipe?.id).toBe(kale?.id);
      expect(db.meals.slot(NEXT, 'dinner')).toMatchObject({
        recipe: { id: pesto, servings: 3 },
        leftoverServings: 2,
      });
      expect(db.meals.slot(addDays(NEXT, 1), 'lunch')?.leftoversOf).toMatchObject({
        date: NEXT,
        meal: 'dinner',
      });
      expect(db.meals.slot(addDays(NEXT, 1), 'dinner')?.text).toBe('Resto avec Paul');
    });

    it('leaves the unchecked lines out, and the leftovers of an unchecked meal, named', async () => {
      await call(week());
      const result = await run({
        ...savedArgs(),
        unchecked: [
          { date: NEXT, meal: 'dinner' },
          { date: addDays(NEXT, 2), meal: 'dinner' },
        ],
      });
      expect(result).toEqual({
        ok: true,
        value: {
          label: '1 case remplie ; laissée telle quelle : mardi midi',
        },
      });
      expect(db.recipes.count()).toBe(1);
      expect(db.meals.slot(NEXT, 'dinner')).toBeUndefined();
      expect(db.meals.slot(addDays(NEXT, 1), 'lunch')).toBeUndefined();
    });

    it('leaves a slot changed since the card as it is, and names it', async () => {
      await call(week());
      db.meals.put(addDays(NEXT, 1), 'dinner', { text: 'Raclette' });
      const result = await run(savedArgs());
      expect(result).toEqual({
        ok: true,
        value: {
          label:
            '3 cases remplies, 1 recette ajoutée au carnet ; laissée telle quelle : mardi soir',
        },
      });
      expect(db.meals.slot(addDays(NEXT, 1), 'dinner')?.text).toBe('Raclette');
    });

    it('skips a recipe deleted since the card', async () => {
      await call({
        start: NEXT,
        slots: [
          { date: NEXT, meal: 'dinner', recipeId: pesto },
          { date: NEXT, meal: 'lunch', text: 'Salade' },
        ],
      });
      db.recipes.remove(pesto);
      expect((await run(savedArgs())).ok).toBe(true);
      expect(db.meals.slot(NEXT, 'dinner')).toBeUndefined();
      expect(db.meals.slot(NEXT, 'lunch')?.text).toBe('Salade');
    });

    it('keeps no new recipe whose slot the week refuses', async () => {
      db.meals.put(NEXT, 'dinner', { text: 'Soupe' });
      await call({
        start: NEXT,
        slots: [
          { date: NEXT, meal: 'dinner', newRecipe: KALE },
          { date: NEXT, meal: 'lunch', text: 'Salade' },
        ],
      });
      // Leftovers of a meal without recipe leave its slot as it was: only the week refuses it.
      db.meals.put(addDays(NEXT, 1), 'lunch', {
        leftoversOf: db.meals.slot(NEXT, 'dinner')?.id ?? '',
      });
      expect(await run(savedArgs())).toEqual({
        ok: true,
        value: { label: '1 case remplie ; laissée telle quelle : lundi soir' },
      });
      expect(db.recipes.count()).toBe(1);
      expect(db.meals.slot(NEXT, 'dinner')?.text).toBe('Soupe');
    });

    it('fails as changed, writing nothing, when every slot changed', async () => {
      await call({ start: NEXT, slots: [{ date: NEXT, meal: 'lunch', newRecipe: KALE }] });
      db.meals.put(NEXT, 'lunch', { text: 'Cantine' });
      expect(await run(savedArgs())).toEqual({
        ok: false,
        error: MEAL_PLAN_CHANGED,
        failure: 'changed',
      });
      expect(db.recipes.count()).toBe(1);
    });

    it('writes nothing twice when carried out again', async () => {
      await call(week());
      await run(savedArgs());
      // Nothing entered the notebook this time: the label says so.
      expect(await run(savedArgs())).toEqual({ ok: true, value: { label: '4 cases remplies' } });
      expect(db.recipes.count()).toBe(2);
      expect(db.meals.week(NEXT).slots).toHaveLength(4);
    });

    it('leaves leftovers whose servings changed since as they are, and names them', async () => {
      await call(week());
      await run(savedArgs());
      db.meals.setServings(addDays(NEXT, 1), 'lunch', 1);
      expect(await run(savedArgs())).toEqual({
        ok: true,
        value: { label: '3 cases remplies ; laissée telle quelle : mardi midi' },
      });
      expect(db.meals.slot(addDays(NEXT, 1), 'lunch')?.leftoversOf?.servings).toBe(1);
    });

    it('keeps no new recipe past the ceiling of the notebook: nothing is written', async () => {
      await call(week());
      for (let i = 1; i < MAX_RECIPES; i++) {
        db.recipes.create({ ...PESTO, title: `Recette ${String(i)}` }, { kind: 'manual' });
      }
      expect(await run(savedArgs())).toEqual({ ok: false, error: RECIPES_FULL });
      expect(db.meals.week(NEXT).slots).toHaveLength(0);
    });
  });
});
