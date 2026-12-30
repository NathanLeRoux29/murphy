import { describe, expect, it } from 'vitest';
import { actionProposalSchema, actionSchema } from './actions';
import { activityEntrySchema } from './api';
import {
  MAX_MEAL_PLAN_LINES,
  mealActionCardSchema,
  mealSlotShown,
  mealToolResultSchema,
} from './mealCards';
import { MAX_MEAL_TEXT_LENGTH, type MealSlot } from './meals';
import { streamEventSchema } from './streamEvents';

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const DATE = '2026-12-29T10:00:00.000Z';

const gratin = {
  title: 'Gratin dauphinois',
  servings: 6,
  prepMinutes: 20,
  cookMinutes: 60,
  category: 'main',
  ingredients: [{ quantity: 1.2, unit: 'kg', name: 'pommes de terre', detail: null }],
  steps: [{ text: 'Cuire 1 h.', durationSeconds: 3600 }],
};

const planCard = {
  kind: 'plan',
  start: '2027-01-04',
  lines: [
    {
      date: '2027-01-04',
      meal: 'dinner',
      checked: true,
      content: {
        kind: 'recipe',
        recipeId: ID,
        title: 'Pâtes au pesto',
        totalMinutes: 15,
        servings: 2,
      },
      replaces: null,
    },
    {
      date: '2027-01-05',
      meal: 'dinner',
      checked: true,
      content: { kind: 'newRecipe', recipe: gratin, servings: 4 },
      replaces: { kind: 'text', title: 'Resto' },
    },
    {
      date: '2027-01-06',
      meal: 'lunch',
      checked: false,
      content: {
        kind: 'leftovers',
        of: { date: '2027-01-05', meal: 'dinner' },
        title: 'Gratin dauphinois',
        servings: 2,
      },
      replaces: null,
    },
    {
      date: '2027-01-07',
      meal: 'lunch',
      checked: true,
      content: { kind: 'text', text: 'Cantine' },
      replaces: { kind: 'leftovers', title: 'Soupe de potiron', servings: 1 },
    },
  ],
};

describe('mealActionCardSchema', () => {
  it('reads the card « Remplir la semaine » line by line, each checked or not', () => {
    expect(mealActionCardSchema.parse(planCard)).toEqual(planCard);
  });

  it(`holds 1 to ${String(MAX_MEAL_PLAN_LINES)} lines: two meals a day for a week`, () => {
    expect(MAX_MEAL_PLAN_LINES).toBe(14);
    expect(mealActionCardSchema.safeParse({ ...planCard, lines: [] }).success).toBe(false);
    const [line] = planCard.lines;
    expect(
      mealActionCardSchema.safeParse({
        ...planCard,
        lines: Array.from({ length: MAX_MEAL_PLAN_LINES + 1 }, () => line),
      }).success,
    ).toBe(false);
  });

  it('refuses a content it does not know, and a text too long', () => {
    const [line] = planCard.lines;
    expect(
      mealActionCardSchema.safeParse({
        ...planCard,
        lines: [{ ...line, content: { kind: 'pizza' } }],
      }).success,
    ).toBe(false);
    expect(
      mealActionCardSchema.safeParse({
        ...planCard,
        lines: [{ ...line, content: { kind: 'text', text: 'a'.repeat(MAX_MEAL_TEXT_LENGTH + 1) } }],
      }).success,
    ).toBe(false);
  });

  it('rides the card of an action, and reads a damaged one as none', () => {
    const proposal = {
      title: 'Remplir la semaine du 4 janv. ?',
      detail: 'Lun. soir',
      meal: planCard,
    };
    expect(actionProposalSchema.parse(proposal).meal).toEqual(planCard);
    const read = actionSchema.parse({
      id: ID,
      tool: 'meals_plan',
      state: 'pending',
      proposal: { ...proposal, meal: { kind: 'plan' } },
      args: {},
    });
    expect(read.proposal.meal).toBeUndefined();
    expect(read.proposal.detail).toBe('Lun. soir');
  });
});

describe('mealToolResultSchema', () => {
  it('reads the change of one slot, with what stood before and after, servings included', () => {
    const changed = {
      action: 'changed',
      date: '2027-01-05',
      meal: 'dinner',
      before: { kind: 'recipe', title: 'Gratin dauphinois', servings: 2 },
      after: { kind: 'recipe', title: 'Gratin dauphinois', servings: 4 },
    };
    expect(mealToolResultSchema.parse(changed)).toEqual(changed);
    const filled = {
      ...changed,
      before: null,
      after: { kind: 'leftovers', title: 'Gratin', servings: 2 },
    };
    expect(mealToolResultSchema.parse(filled)).toEqual(filled);
    const emptied = { ...changed, after: null };
    expect(mealToolResultSchema.parse(emptied)).toEqual(emptied);
    // A recipe or leftovers say their servings.
    for (const kind of ['recipe', 'leftovers']) {
      expect(
        mealToolResultSchema.safeParse({ ...changed, after: { kind, title: 'Gratin' } }).success,
      ).toBe(false);
    }
  });

  it('reads the mark of « Faire les courses »: the week, from which day, how many meals and needs', () => {
    const shopping = {
      action: 'shopping',
      start: '2026-12-28',
      from: '2026-12-30',
      meals: 5,
      needs: 9,
    };
    expect(mealToolResultSchema.parse(shopping)).toEqual(shopping);
    expect(mealToolResultSchema.safeParse({ ...shopping, needs: -1 }).success).toBe(false);
  });

  it('rides a bubble and its event, read as none when it is damaged', () => {
    const shopping = {
      action: 'shopping',
      start: '2026-12-28',
      from: '2026-12-30',
      meals: 5,
      needs: 9,
    };
    expect(
      activityEntrySchema.parse({ tool: 'meals', label: 'a fait', state: 'done', meal: shopping })
        .meal,
    ).toEqual(shopping);
    expect(
      activityEntrySchema.parse({
        tool: 'meals',
        label: 'a fait',
        state: 'done',
        meal: { action: 'shopping' },
      }).meal,
    ).toBeUndefined();
    const event = streamEventSchema.parse({
      type: 'tool-result',
      toolCallId: ID,
      tool: 'meals',
      label: 'a fait',
      state: 'done',
      meal: shopping,
    });
    expect(event.type === 'tool-result' && event.meal).toEqual(shopping);
  });
});

describe('mealSlotShown', () => {
  const base: MealSlot = {
    id: ID,
    date: '2027-01-05',
    meal: 'dinner',
    recipe: null,
    text: null,
    leftoversOf: null,
    leftoverServings: 0,
    createdAt: DATE,
    updatedAt: DATE,
  };

  it('says a slot by its kind, its title and its servings: a recipe, a text, or leftovers', () => {
    expect(
      mealSlotShown({
        ...base,
        recipe: { id: OTHER_ID, title: 'Gratin', totalMinutes: 80, hasPhoto: false, servings: 2 },
      }),
    ).toEqual({ kind: 'recipe', title: 'Gratin', servings: 2 });
    expect(mealSlotShown({ ...base, text: 'Resto' })).toEqual({ kind: 'text', title: 'Resto' });
    expect(
      mealSlotShown({
        ...base,
        leftoversOf: {
          slotId: OTHER_ID,
          date: '2027-01-04',
          meal: 'dinner',
          title: 'Soupe',
          servings: 2,
        },
      }),
    ).toEqual({ kind: 'leftovers', title: 'Soupe', servings: 2 });
  });

  it('reads a slot that holds nothing, which no store gives, as an empty text', () => {
    expect(mealSlotShown(base)).toEqual({ kind: 'text', title: '' });
  });
});
